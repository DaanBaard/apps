// Edge function "todothuis": de enige toegang tot de database.
// Aanmelden gaat met de pincode; daarna hoort bij elk verzoek een sessietoken.
import postgres from "npm:postgres@3.4.7";
import webpush from "npm:web-push@3.6.7";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3, idle_timeout: 20 });

const APP_URL = "https://daanbaard.github.io/apps/todothuis/";
const ALLOWED_ORIGIN = Deno.env.get("TODOTHUIS_ORIGIN") ?? "https://daanbaard.github.io";

// Vier cijfers zijn snel te raden, dus het aantal foute pogingen is begrensd voor
// iedereen samen. Wie al is aangemeld merkt daar niets van.
const MAX_FAILS_HOUR = 8;
const MAX_FAILS_DAY = 25;

const CORS = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "content-type, x-session",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin",
};

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function sha256(text: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function taskId(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new HttpError(400, "Ongeldige taak");
  return value;
}

function taskTitle(value: unknown): string {
  const title = typeof value === "string" ? value.trim() : "";
  if (!title || title.length > 300) throw new HttpError(400, "Vul een taak in van maximaal 300 tekens");
  return title;
}

function person(value: unknown): number {
  if (value !== 1 && value !== 2) throw new HttpError(400, "Onbekende persoon");
  return value;
}

const personOrNull = (value: unknown) => (value == null ? null : person(value));

async function login(pin: unknown) {
  if (typeof pin !== "string" || !/^\d{4}$/.test(pin)) throw new HttpError(400, "Vul vier cijfers in");
  const result = await sql.begin(async (tx) => {
    // Eén poging tegelijk, anders zijn de limieten met gelijktijdige verzoeken te omzeilen.
    await tx`select pg_advisory_xact_lock(hashtext('todothuis-login'))`;
    await tx`delete from todothuis.failed_logins where at < now() - interval '1 day'`;
    const [fails] = await tx`
      select count(*)::int as day, (count(*) filter (where at > now() - interval '1 hour'))::int as hour
      from todothuis.failed_logins`;
    if (fails.hour >= MAX_FAILS_HOUR || fails.day >= MAX_FAILS_DAY) return "locked";
    const [row] = await tx`
      select coalesce(pin_hash = extensions.crypt(${pin}, pin_hash), false) as ok from todothuis.config`;
    if (!row.ok) {
      await tx`insert into todothuis.failed_logins default values`;
      return "wrong";
    }
    const token = crypto.randomUUID() + crypto.randomUUID();
    await tx`insert into todothuis.sessions (token_hash) values (${await sha256(token)})`;
    return { token };
  });
  if (result === "locked") throw new HttpError(429, "Te veel foute pogingen. Probeer het later opnieuw.");
  if (result === "wrong") throw new HttpError(403, "Die pincode klopt niet");
  return result;
}

async function vapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const [existing] = await sql`select vapid from todothuis.config where vapid is not null`;
  if (existing) return existing.vapid;
  await sql`update todothuis.config set vapid = ${sql.json(webpush.generateVAPIDKeys())} where vapid is null`;
  const [row] = await sql`select vapid from todothuis.config`;
  return row.vapid;
}

async function notify(to: number, title: string, body: string, tag: string) {
  const subs = await sql`
    select p.endpoint, p.p256dh, p.auth
    from todothuis.push_subscriptions p join todothuis.sessions s using (token_hash)
    where s.person_id = ${to}`;
  if (!subs.length) return;
  const keys = await vapidKeys();
  await Promise.all(subs.map(async (sub) => {
    try {
      const details = webpush.generateRequestDetails(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify({ title, body, tag }),
        { vapidDetails: { subject: APP_URL, ...keys }, TTL: 7 * 24 * 3600, urgency: "high" },
      );
      const headers = { ...details.headers } as Record<string, string>;
      delete headers["Content-Length"];
      const res = await fetch(details.endpoint, {
        method: "POST",
        headers,
        body: new Uint8Array(details.body!),
      });
      await res.body?.cancel();
      if (res.status === 404 || res.status === 410) {
        await sql`delete from todothuis.push_subscriptions where endpoint = ${sub.endpoint}`;
      } else if (!res.ok) {
        console.error("Pushmelding geweigerd", new URL(sub.endpoint).host, res.status);
      }
    } catch (err) {
      console.error("Pushmelding mislukt", err);
    }
  }));
}

async function list(me: number) {
  const [people, open, done] = await Promise.all([
    sql`select id, name from todothuis.people order by id`,
    sql`select * from todothuis.tasks where done_at is null order by created_at desc`,
    sql`select * from todothuis.tasks where done_at is not null order by done_at desc limit 50`,
  ]);
  return { me, people, tasks: [...open, ...done] };
}

// deno-lint-ignore no-explicit-any
async function handle(req: Request, input: any) {
  if (input.action === "login") return await login(input.pin);

  const token = req.headers.get("x-session");
  if (!token) throw new HttpError(401, "Niet aangemeld");
  const hash = await sha256(token);
  const [session] = await sql`
    update todothuis.sessions set last_seen = now() where token_hash = ${hash} returning person_id`;
  if (!session) throw new HttpError(401, "Niet aangemeld");

  if (input.action === "logout") {
    await sql`delete from todothuis.sessions where token_hash = ${hash}`;
    return { ok: true };
  }
  if (input.action === "set_person") {
    const id = person(input.person);
    await sql`update todothuis.sessions set person_id = ${id} where token_hash = ${hash}`;
    return await list(id);
  }

  const me: number | null = session.person_id;
  if (me === null) throw new HttpError(409, "Kies eerst wie je bent");

  const tellAssignee = async (to: number, title: string, id: string) => {
    const [row] = await sql`select name from todothuis.people where id = ${me}`;
    const sending = notify(to, `Taak van ${row.name}`, title, id);
    // Laat de app niet wachten op de pushdienst.
    // deno-lint-ignore no-explicit-any
    const runtime = (globalThis as any).EdgeRuntime;
    if (runtime?.waitUntil) runtime.waitUntil(sending);
    else await sending;
  };

  switch (input.action) {
    case "list":
      return await list(me);

    case "add": {
      const id = taskId(input.id);
      const title = taskTitle(input.title);
      const to = personOrNull(input.assigned_to);
      const added = await sql`
        insert into todothuis.tasks (id, title, created_by, assigned_to)
        values (${id}, ${title}, ${me}, ${to}) on conflict (id) do nothing returning id`;
      if (added.length && to !== null && to !== me) await tellAssignee(to, title, id);
      return await list(me);
    }

    case "update": {
      const id = taskId(input.id);
      const title = taskTitle(input.title);
      const to = personOrNull(input.assigned_to);
      const changed = await sql`
        with before as (select id, assigned_to from todothuis.tasks where id = ${id} for update)
        update todothuis.tasks t set title = ${title}, assigned_to = ${to}
        from before where t.id = before.id
        returning before.assigned_to as previous, t.done_at`;
      if (!changed.length) throw new HttpError(404, "Deze taak bestaat niet meer");
      const { previous, done_at } = changed[0];
      if (to !== null && to !== me && to !== previous && !done_at) await tellAssignee(to, title, id);
      return await list(me);
    }

    case "done": {
      const id = taskId(input.id);
      // Wie het eerst afvinkt, blijft staan.
      if (input.done === true) {
        await sql`update todothuis.tasks set done_by = ${me}, done_at = now() where id = ${id} and done_at is null`;
      } else {
        await sql`update todothuis.tasks set done_by = null, done_at = null where id = ${id}`;
      }
      return await list(me);
    }

    case "delete":
      await sql`delete from todothuis.tasks where id = ${taskId(input.id)}`;
      return await list(me);

    case "push_key":
      return { key: (await vapidKeys()).publicKey };

    case "subscribe": {
      const { endpoint, keys } = input.subscription ?? {};
      if (
        typeof endpoint !== "string" || !endpoint.startsWith("https://") || endpoint.length > 2000 ||
        typeof keys?.p256dh !== "string" || typeof keys?.auth !== "string"
      ) throw new HttpError(400, "Ongeldige aanmelding voor meldingen");
      await sql`
        insert into todothuis.push_subscriptions (endpoint, p256dh, auth, token_hash)
        values (${endpoint}, ${keys.p256dh}, ${keys.auth}, ${hash})
        on conflict (endpoint) do update
          set p256dh = excluded.p256dh, auth = excluded.auth, token_hash = excluded.token_hash`;
      return { ok: true };
    }

    default:
      throw new HttpError(400, "Onbekende actie");
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "Niet toegestaan" }, 405);
  try {
    const input = await req.json().catch(() => null);
    if (!input || typeof input !== "object") throw new HttpError(400, "Ongeldig verzoek");
    return json(await handle(req, input));
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error(err);
    return json({ error: "Er ging iets mis op de server" }, 500);
  }
});
