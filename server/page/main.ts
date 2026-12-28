// The local page. Names, paths and titles come from outside, so they are only ever set
// as text.

const SESSION_KEY = "session";
const OPEN_AGAIN = "Open the page again with: npm run page";

function byId(id: string): HTMLElement {
  return document.getElementById(id)!;
}

function showNotice(message: string): void {
  const notice = byId("notice");
  notice.textContent = message;
  notice.hidden = message === "";
}

// The code of the link, which is removed from the address before anything else is done
function takeCode(): string | null {
  const code = new URLSearchParams(location.hash.slice(1)).get("code");
  history.replaceState(null, "", location.pathname);
  return code;
}

async function openSession(code: string): Promise<string | null> {
  const res = await fetch("/page/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) {
    return null;
  }
  return ((await res.json()) as { token: string }).token;
}

async function start(): Promise<void> {
  const code = takeCode();
  if (code !== null) {
    sessionStorage.removeItem(SESSION_KEY);
    const token = await openSession(code);
    if (token !== null) {
      sessionStorage.setItem(SESSION_KEY, token);
    }
  }
  const token = sessionStorage.getItem(SESSION_KEY);
  if (token === null) {
    showNotice(OPEN_AGAIN);
    return;
  }
  const res = await fetch("/page/api/state", { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) {
    sessionStorage.removeItem(SESSION_KEY);
    showNotice(OPEN_AGAIN);
    return;
  }
  const { pcName } = (await res.json()) as { pcName: string };
  byId("pc").textContent = pcName;
  showNotice("");
}

// A new link pasted in this tab only changes the fragment, which loads nothing
window.addEventListener("hashchange", () => location.reload());

start().catch(() => showNotice("Can't reach gitaway. Is it running?"));
