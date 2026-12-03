import { el } from "/api.js";
import { formatTokens } from "/scene/format.js";

const number = value => new Intl.NumberFormat().format(value || 0);

export async function renderSummary(body, api) {
  body.replaceChildren();
  const root = el("div", "summary-view");
  const status = el("p", "metrics-status", "Loading usage summary…");
  status.setAttribute("role", "status");
  const tokens = el("div", "cards summary-tokens");
  const tokenBox = el("section", "settings-card");
  tokenBox.append(el("h2", "", "Tokens"), tokens);
  const controls = el("div", "task-toolbar");
  const refresh = el("button", "action-btn", "Check now"); refresh.type = "button";
  controls.append(refresh); root.append(controls, status, tokenBox);
  body.append(root);
  let data;
  const draw = () => {
    if (!data) return;
    tokens.replaceChildren();
    for (const [label, value] of [["Today (UTC)", data.tokens.today], ["Last 7 days", data.tokens.week], ["Last 30 days", data.tokens.month]]) {
      const card = el("div", "card");
      const shown = el("div", "value", formatTokens(value));
      shown.title = `${number(value)} tokens`;
      card.append(el("div", "label", label), shown);
      tokens.append(card);
    }
  };
  let loading = false;
  const load = async () => {
    if (loading) return; loading = true; refresh.disabled = true;
    try {
      data = await api("/api/admin/metrics/summary");
      status.textContent = data.note;
      status.classList.remove("tone-error");
      draw();
    } catch (error) { status.textContent = error.message; status.classList.add("tone-error"); }
    finally { loading = false; refresh.disabled = false; }
  };
  refresh.onclick = () => load();
  await load();
  // Data reloads every minute while visible.
  let ticks = 0;
  const timer = setInterval(() => {
    if (!root.isConnected) return clearInterval(timer);
    if (document.hidden) return;
    if (++ticks % 2 === 0) load(); else draw();
  }, 30000);
}
