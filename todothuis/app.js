"use strict";

const TOKEN_KEY = "todothuis-token";
const REFRESH_MS = 5000;
const $ = (id) => document.getElementById(id);

let token = localStorage.getItem(TOKEN_KEY);
let state = null; // { me, people, tasks }
let filter = "all";
let addFor = null;
let editing = null; // { id, to }
let pending = 0; // lopende wijzigingen: dan geen tussentijdse verversing tonen
let version = 0; // elke wijziging hoogt dit op, zodat een ouder antwoord niets overschrijft
let swReady = null;

/* ---------- Server ---------- */

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(action, data = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers["x-session"] = token;
  let res;
  try {
    res = await fetch(TODOTHUIS_API, { method: "POST", headers, body: JSON.stringify({ ...data, action }) });
  } catch {
    throw new ApiError(0, "Geen verbinding. Controleer je internet en probeer het opnieuw.");
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error || "Er ging iets mis. Probeer het opnieuw.");
  return body;
}

function handleError(err) {
  if (err.status === 401) return signedOut();
  if (err.status === 409) return show("who");
  if (!(err instanceof ApiError)) console.error(err);
  $("status").textContent = err instanceof ApiError ? err.message : "Er ging iets mis. Probeer het opnieuw.";
  $("status").hidden = false;
}

async function refresh() {
  if (!token || pending) return;
  const started = version;
  try {
    const next = await api("list");
    if (started !== version) return;
    state = next;
    $("status").hidden = true;
    show("app");
    render();
  } catch (err) {
    if (started === version) handleError(err);
  }
}

// Past de wijziging meteen toe op het scherm en stuurt haar daarna op.
async function change(action, data, optimistic) {
  const before = state;
  const mine = ++version;
  pending++;
  state = { ...state, tasks: optimistic(state.tasks) };
  render();
  try {
    const next = await api(action, data);
    if (mine === version) state = next;
    $("status").hidden = true;
    return true;
  } catch (err) {
    if (mine === version) state = before;
    handleError(err);
    return false;
  } finally {
    pending--;
    render();
    // Liep er intussen nog een wijziging, haal dan de echte stand op.
    if (!pending && mine !== version) refresh();
  }
}

/* ---------- Schermen ---------- */

function show(id) {
  for (const screen of ["pin", "who", "app"]) $(screen).hidden = screen !== id;
}

function signedOut() {
  token = null;
  state = null;
  version++;
  localStorage.removeItem(TOKEN_KEY);
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  setPin("");
  show("pin");
}

/* ---------- Pincode ---------- */

let pin = "";
let checking = false;

function setPin(value) {
  pin = value;
  [...$("dots").children].forEach((dot, i) => dot.classList.toggle("on", i < pin.length));
  $("dots").setAttribute("aria-label", `${pin.length} van 4 cijfers ingevuld`);
}

async function pressKey(key) {
  if (checking) return;
  if (key === "back") return setPin(pin.slice(0, -1));
  if (pin.length >= 4) return;
  $("pin-error").textContent = "";
  setPin(pin + key);
  if (pin.length < 4) return;
  checking = true;
  $("pin-label").textContent = "Even controleren";
  try {
    token = (await api("login", { pin })).token;
    localStorage.setItem(TOKEN_KEY, token);
    $("who-error").textContent = "";
    show("who");
  } catch (err) {
    $("pin-error").textContent = err.message;
  } finally {
    checking = false;
    $("pin-label").textContent = "Vul de pincode in";
    setPin("");
  }
}

for (const key of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "back"]) {
  if (!key) {
    $("keys").append(document.createElement("span"));
    continue;
  }
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = key === "back" ? "Wis" : key;
  if (key === "back") button.className = "back";
  button.addEventListener("click", () => pressKey(key));
  $("keys").append(button);
}

document.addEventListener("keydown", (event) => {
  if ($("pin").hidden || event.ctrlKey || event.metaKey || event.altKey) return;
  if (/^\d$/.test(event.key)) pressKey(event.key);
  if (event.key === "Backspace") pressKey("back");
});

async function choosePerson(id) {
  $("who-error").textContent = "";
  version++;
  try {
    state = await api("set_person", { person: id });
    addFor = null;
    filter = "all";
    show("app");
    render();
    updatePush();
  } catch (err) {
    if (err.status === 401) return signedOut();
    if ($("who").hidden) handleError(err);
    else $("who-error").textContent = err.message;
  }
}

for (const button of document.querySelectorAll("[data-person]")) {
  button.addEventListener("click", () => choosePerson(Number(button.dataset.person)));
}

/* ---------- Lijst ---------- */

const nameOf = (id) => state.people.find((p) => p.id === id)?.name ?? "?";
const partner = () => state.people.find((p) => p.id !== state.me);

function avatar(id) {
  const el = document.createElement("span");
  el.className = `avatar p${id}`;
  el.textContent = nameOf(id)[0];
  return el;
}

function when(iso) {
  const date = new Date(iso);
  const time = date.toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" });
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  if (date >= midnight) return `vandaag om ${time}`;
  midnight.setDate(midnight.getDate() - 1);
  if (date >= midnight) return `gisteren om ${time}`;
  return `${date.toLocaleDateString("nl-NL", { day: "numeric", month: "long" })} om ${time}`;
}

function segments(container, options, selected, onSelect) {
  const buttons = options.map(([value, label]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.setAttribute("aria-pressed", String(value === selected));
    button.addEventListener("click", () => {
      for (const other of container.children) other.setAttribute("aria-pressed", String(other === button));
      onSelect(value);
    });
    return button;
  });
  container.replaceChildren(...buttons);
}

const assigneeOptions = () => [[null, "Samen"], ...state.people.map((p) => [p.id, p.name])];

function taskItem(task) {
  const li = document.createElement("li");
  li.dataset.id = task.id;
  if (task.done_at) li.className = `is-done by-${task.done_by}`;

  const check = document.createElement("button");
  check.className = "check";
  check.setAttribute("role", "checkbox");
  check.setAttribute("aria-checked", String(Boolean(task.done_at)));
  check.setAttribute("aria-label", `${task.title} afvinken`);
  check.innerHTML =
    '<span><svg viewBox="0 0 14 14" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 7.5l3 3 6-7"/></svg></span>';
  check.addEventListener("click", () => toggle(task));

  const open = document.createElement("button");
  open.className = "task";
  const text = document.createElement("span");
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = task.title;
  const meta = document.createElement("span");
  meta.className = "meta";
  if (task.done_at) meta.textContent = `Afgevinkt door ${nameOf(task.done_by)}, ${when(task.done_at)}`;
  else if (task.assigned_to) meta.textContent = `Voor ${nameOf(task.assigned_to)}`;
  text.append(title);
  if (meta.textContent) text.append(meta);
  open.append(text);
  const shown = task.done_at ? task.done_by : task.assigned_to;
  if (shown) open.append(avatar(shown));
  open.addEventListener("click", () => openEdit(task));

  li.append(check, open);
  return li;
}

function render() {
  if (!state) return;
  // Onthoud de focus, want de lijst wordt opnieuw opgebouwd.
  const focused = document.activeElement?.closest?.("li[data-id]");
  const focus = focused && { id: focused.dataset.id, cls: document.activeElement.className };

  const name = document.createElement("span");
  name.textContent = nameOf(state.me);
  $("me").replaceChildren(name, avatar(state.me));

  segments($("filter"), [["all", "Alles"], ["me", "Voor mij"], ["partner", `Voor ${partner().name}`]], filter, (value) => {
    filter = value;
    render();
  });
  segments($("add-for"), assigneeOptions(), addFor, (value) => (addFor = value));

  const wanted = { me: state.me, partner: partner().id }[filter];
  const tasks = state.tasks.filter((t) => filter === "all" || t.assigned_to === wanted);
  const open = tasks.filter((t) => !t.done_at);
  const done = tasks.filter((t) => t.done_at).sort((a, b) => b.done_at.localeCompare(a.done_at));
  $("open").replaceChildren(...open.map(taskItem));
  $("done").replaceChildren(...done.map(taskItem));
  $("done-section").hidden = !done.length;
  $("empty").hidden = open.length > 0;
  $("empty").textContent = {
    all: "Er staat niets open. Voeg hieronder een taak toe.",
    me: "Er staan geen taken op jouw naam.",
    partner: `Er staan geen taken op naam van ${partner().name}.`,
  }[filter];

  if (focus) document.querySelector(`li[data-id="${focus.id}"] .${focus.cls}`)?.focus();
}

function toggle(task) {
  const done = !task.done_at;
  change("done", { id: task.id, done }, (tasks) =>
    tasks.map((t) =>
      t.id === task.id
        ? { ...t, done_by: done ? state.me : null, done_at: done ? new Date().toISOString() : null }
        : t
    ));
}

$("add").addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = $("add-title").value.trim();
  if (!title) return $("add-title").focus();
  const task = { id: crypto.randomUUID(), title, assigned_to: addFor };
  $("add-title").value = "";
  if (filter !== "all" && addFor !== { me: state.me, partner: partner().id }[filter]) filter = "all";
  addFor = null; // anders krijgt de ander ongemerkt ook de volgende taak
  const saved = await change("add", task, (tasks) => [
    { ...task, created_by: state.me, created_at: new Date().toISOString(), done_by: null, done_at: null },
    ...tasks,
  ]);
  if (!saved && !$("add-title").value) $("add-title").value = title;
});

/* ---------- Wijzigen ---------- */

function openEdit(task) {
  editing = { id: task.id, to: task.assigned_to };
  $("edit-title").value = task.title;
  segments($("edit-for"), assigneeOptions(), editing.to, (value) => (editing.to = value));
  $("edit-meta").textContent = `Toegevoegd door ${nameOf(task.created_by)}, ${when(task.created_at)}`;
  $("edit-delete").textContent = "Verwijder";
  $("edit").showModal();
}

$("edit-form").addEventListener("submit", (event) => {
  const title = $("edit-title").value.trim();
  if (!title) {
    event.preventDefault();
    return $("edit-title").focus();
  }
  const { id, to } = editing;
  change("update", { id, title, assigned_to: to }, (tasks) =>
    tasks.map((t) => (t.id === id ? { ...t, title, assigned_to: to } : t)));
});

$("edit-cancel").addEventListener("click", () => $("edit").close());
$("edit-delete").addEventListener("click", () => {
  if ($("edit-delete").textContent === "Verwijder") {
    $("edit-delete").textContent = "Echt verwijderen?";
    return;
  }
  const { id } = editing;
  $("edit").close();
  change("delete", { id }, (tasks) => tasks.filter((t) => t.id !== id));
});

/* ---------- Account ---------- */

$("me").addEventListener("click", () => {
  $("account-heading").textContent = `Je gebruikt de app als ${nameOf(state.me)}`;
  $("switch").textContent = `Verder als ${partner().name}`;
  $("account").showModal();
});
$("account-close").addEventListener("click", () => $("account").close());
$("switch").addEventListener("click", () => {
  $("account").close();
  choosePerson(partner().id);
});
$("logout").addEventListener("click", async () => {
  try {
    await api("logout");
    const registration = await swReady;
    const subscription = await registration?.pushManager?.getSubscription();
    await subscription?.unsubscribe();
  } catch (err) {
    if (err.status !== 401) {
      $("account").close();
      return handleError(err);
    }
  }
  signedOut();
});

/* ---------- Meldingen ---------- */

const pushSupported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function keyBytes(base64url) {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

async function subscribe() {
  const registration = await swReady;
  const { key } = await api("push_key");
  const applicationServerKey = keyBytes(key);
  let subscription = await registration.pushManager.getSubscription();
  const current = subscription?.options.applicationServerKey;
  if (current && String(new Uint8Array(current)) !== String(applicationServerKey)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
  await api("subscribe", { subscription: subscription.toJSON() });
}

async function updatePush() {
  if (!pushSupported || !state) return;
  const permission = Notification.permission;
  $("push").hidden = permission === "granted";
  $("push-on").hidden = permission === "denied";
  $("push-text").textContent = permission === "denied"
    ? "Meldingen staan uit voor deze site. Zet ze aan bij de site-instellingen van je browser."
    : `Krijg een melding als ${partner().name} je een taak geeft.`;
  if (permission !== "granted") return;
  try {
    await subscribe();
  } catch (err) {
    console.error(err);
    $("push").hidden = false;
    $("push-text").textContent = "Meldingen aanzetten is niet gelukt. Probeer het opnieuw.";
  }
}

$("push-on").addEventListener("click", async () => {
  $("push-on").disabled = true;
  try {
    await Notification.requestPermission();
    await updatePush();
  } finally {
    $("push-on").disabled = false;
  }
});

/* ---------- Start ---------- */

if ("serviceWorker" in navigator) {
  swReady = navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready);
  swReady.catch(console.error);
  navigator.serviceWorker.addEventListener("message", refresh);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh();
});
setInterval(() => {
  if (!document.hidden && !$("app").hidden) refresh();
}, REFRESH_MS);

if (token) {
  refresh().then(() => {
    if (state) updatePush();
    else if (token && $("who").hidden) {
      // Nog geen verbinding: toon de melding, de lijst volgt zodra het weer lukt.
      show("app");
    }
  });
} else {
  show("pin");
}
