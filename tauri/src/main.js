import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { confirm as dialogConfirm, message as dialogMessage } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import Sortable from "sortablejs";
import {
  cellValuesForOrder,
  moveInArray,
  resizeColumnBoundary
} from "./table-model.js";
import { bindColumnResize, columnDragOptions } from "./table-drag.js";
import {
  newRule,
  parseKeywords,
  ruleSummary,
  validateRule
} from "./rules-model.js";
import { aboutContent, PROJECT_URL } from "./about-model.js";
import {
  createDefaultConfig,
  getInsecureHttpSaveAction,
  requiresConfigOverwriteConfirmation,
  resolveTheme,
  restoreSettingsState
} from "./settings-model.js";
import { createHistoryPoller, createLatestRefresh } from "./history-poller.js";

const PAGES = [
  { id: "push", label: "推送" },
  { id: "rules", label: "规则" },
  { id: "settings", label: "设置" },
  { id: "about", label: "关于" }
];

let currentPage = "push";
let config = null;
let uiState = null;
let pushTable = null;
let rules = [];
let editingId = null;
let isMobile = false;
let appVersion = "";
let configLoadFailed = false;
let historyPoller = null;
const pushRefresh = createLatestRefresh({
  load: () => invoke("get_messages"),
  apply: renderPushMessages
});

const COLUMNS = [
  { id: "time", title: "时间" },
  { id: "title", title: "标题" },
  { id: "message", title: "内容" }
];

const MIN_COLUMN_WIDTHS = { time: 120, title: 80, message: 160 };

function el(id) { return document.getElementById(id); }

async function confirmBox(message, title) {
  try {
    return await dialogConfirm(message, { title, kind: "warning" });
  } catch {
    return false;
  }
}

async function alertBox(message, title) {
  try {
    await dialogMessage(message, { title });
  } catch {
    // 平台不支持原生消息框时静默
  }
}

function buildNav() {
  const nav = el("nav");
  nav.setAttribute("aria-label", "主导航");
  nav.innerHTML = "";
  for (const page of PAGES) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "nav-item";
    item.dataset.page = page.id;
    item.textContent = page.label;
    item.addEventListener("click", () => switchPage(page.id));
    nav.appendChild(item);
  }
}

function switchPage(id) {
  if (currentPage === "settings" && id !== "settings") {
    restoreSavedSettings();
  }
  currentPage = id;
  for (const page of PAGES) {
    el(`page-${page.id}`).hidden = page.id !== id;
    const item = document.querySelector(`.nav-item[data-page="${page.id}"]`);
    const isActive = page.id === id;
    item.classList.toggle("active", isActive);
    if (isActive) {
      item.setAttribute("aria-current", "page");
    } else {
      item.removeAttribute("aria-current");
    }
  }
  if (id === "push" && !historyPoller) refreshPush();
  if (id === "rules") refreshRules();
  if (id === "settings") fillSettings();
  historyPoller?.sync();
}

function applyTheme() {
  const mode = config?.theme_mode || "system";
  document.documentElement.dataset.theme = resolveTheme(
    mode,
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

/* ---------- 推送页 ---------- */

async function refreshPush() {
  return pushRefresh.run();
}

function renderPushMessages(messages) {
  const table = el("push-table");
  const tbody = table.querySelector("tbody");
  tbody.innerHTML = "";
  if (!messages.length) {
    el("push-empty").hidden = false;
    table.hidden = true;
    return;
  }
  el("push-empty").hidden = true;
  table.hidden = false;
  const order =
    uiState?.column_order?.length > 0
      ? uiState.column_order
      : COLUMNS.map((c) => c.id);
  for (const m of messages) {
    const tr = document.createElement("tr");
    tr.title = "双击复制消息内容";
    for (const value of cellValuesForOrder(order, m)) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.appendChild(td);
    }
    tr.addEventListener("dblclick", () => {
      navigator.clipboard?.writeText?.(m.message || "").catch(() => {});
    });
    tbody.appendChild(tr);
  }
}

function buildPushPage() {
  const page = el("page-push");
  page.innerHTML = `
    <div class="page-title">推送</div>
    <div class="toolbar">
      <button type="button" class="btn btn-secondary" id="btn-refresh">刷新</button>
      <button type="button" class="btn btn-secondary" id="btn-clear">清空</button>
    </div>
    <div class="table-wrap">
      <table id="push-table" hidden>
        <thead><tr id="push-head"></tr></thead>
        <tbody></tbody>
      </table>
    </div>
    <div class="empty" id="push-empty">暂无推送</div>
  `;
  pushTable = el("push-table");
  el("btn-refresh").addEventListener("click", refreshPush);
  el("btn-clear").addEventListener("click", async () => {
    if (await confirmBox("确定清空全部推送历史？此操作不可恢复。", "清空历史")) {
      pushRefresh.invalidate();
      await invoke("clear_history");
      await refreshPush();
    }
  });
  const order = uiState?.column_order || COLUMNS.map((c) => c.id);
  const widths = uiState?.column_widths || {};
  const head = el("push-head");
  for (const id of order) {
    const col = COLUMNS.find((c) => c.id === id);
    const th = document.createElement("th");
    th.textContent = col ? col.title : id;
    th.dataset.col = id;
    if (widths[id]) th.style.width = `${widths[id]}px`;
    head.appendChild(th);
  }
  makeTableSortable();
}

/* SortableJS 列排序 + 右侧拖柄调整列宽 */
function makeTableSortable() {
  const table = pushTable;
  if (!table) return;

  table.querySelectorAll("th").forEach((th) => {
    // 右侧列宽拖柄（与列排序互不干扰）
    const handle = document.createElement("span");
    handle.className = "resize-handle";
    handle.setAttribute("aria-hidden", "true");
    th.appendChild(handle);
    bindColumnResize(handle, {
      onStart: (e) => {
        const id = th.dataset.col;
        const nextTh = th.nextElementSibling;
        const nextId = nextTh?.dataset.col ?? null;
        return {
          id,
          nextTh,
          nextId,
          startX: e.clientX,
          startW: th.getBoundingClientRect().width,
          startNext: nextTh ? nextTh.getBoundingClientRect().width : null,
          minCurrent: MIN_COLUMN_WIDTHS[id] ?? 80,
          minNext: nextId ? MIN_COLUMN_WIDTHS[nextId] ?? 80 : null
        };
      },
      onMove: (ev, s) => {
        if (!s) return;
        const { current, next } = resizeColumnBoundary(
          s.startW,
          s.startNext,
          ev.clientX - s.startX,
          s.minCurrent,
          s.minNext
        );
        th.style.width = `${Math.round(current)}px`;
        if (s.nextTh && next != null) {
          s.nextTh.style.width = `${Math.round(next)}px`;
        }
        if (!uiState) uiState = { column_order: [], column_widths: {} };
        uiState.column_widths[s.id] = Math.round(current);
        if (s.nextId && next != null) {
          uiState.column_widths[s.nextId] = Math.round(next);
        }
      },
      onEnd: ({ committed, moved }) => {
        if (committed || moved) {
          persistColumns();
        }
      }
    });
  });

  Sortable.create(
    table.tHead.rows[0],
    columnDragOptions((evt) => {
      const { oldIndex, newIndex } = evt;
      if (oldIndex == null || newIndex == null || oldIndex === newIndex) return;
      for (const row of table.tBodies[0].rows) {
        const ordered = moveInArray(Array.from(row.cells), oldIndex, newIndex);
        ordered.forEach((cell) => row.appendChild(cell));
      }
      persistColumns();
    })
  );
}

async function persistColumns() {
  const table = pushTable;
  if (!table) return;
  const order = Array.from(table.tHead.rows[0].cells).map((th) => th.dataset.col);
  const widths = uiState?.column_widths || {};
  try {
    uiState = await invoke("save_ui_state", { order, widths });
  } catch (error) {
    console.error("save_ui_state failed", error);
  }
}

/* ---------- 规则页 ---------- */

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[c]);
}

function setSegmentedValue(container, value) {
  container.dataset.value = value;
  container.querySelectorAll(".seg-btn").forEach((btn) => {
    const active = btn.dataset.value === value;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function buildRulesPage() {
  const page = el("page-rules");
  page.innerHTML = `
    <div class="page-title">规则</div>
    <div class="page-subtitle">按列表顺序匹配，优先命中生效 · 总开关在设置页</div>
    <div class="toolbar">
      <button type="button" class="btn btn-primary" id="btn-add-rule">添加规则</button>
    </div>
    <div class="card" id="rule-editor" hidden>
      <h3 id="rule-editor-title">新建规则</h3>
      <div class="field">
        <label for="rule-name">规则名称</label>
        <input type="text" id="rule-name" placeholder="如：银行验证码">
      </div>
      <div class="field">
        <label for="rule-keywords">触发关键词</label>
        <input type="text" id="rule-keywords" placeholder="多个关键词用逗号分隔，如：验证码, OTP">
      </div>
      <div class="row">
        <div class="field">
          <label for="rule-min">最小位数</label>
          <input type="number" id="rule-min" min="1" max="20">
        </div>
        <div class="field">
          <label for="rule-max">最大位数</label>
          <input type="number" id="rule-max" min="1" max="20">
        </div>
      </div>
      <div class="field">
        <label id="rule-mode-label">匹配模式</label>
        <div class="segmented" id="rule-mode" data-value="both" role="group" aria-labelledby="rule-mode-label">
          <button type="button" class="seg-btn" data-value="keyword_only" aria-pressed="false">关键词后</button>
          <button type="button" class="seg-btn" data-value="whole_text" aria-pressed="false">全文</button>
          <button type="button" class="seg-btn" data-value="both" aria-pressed="true">关键词后+全文回退</button>
        </div>
      </div>
      <div class="switch-row">
        <label for="rule-enabled">激活此规则</label>
        <label class="switch">
          <input type="checkbox" id="rule-enabled" checked>
          <span class="slider"></span>
        </label>
      </div>
      <div class="toolbar" style="justify-content:flex-end">
        <button type="button" class="btn btn-secondary" id="btn-rule-cancel">取消</button>
        <button type="button" class="btn btn-primary" id="btn-rule-save">保存</button>
      </div>
    </div>
    <div class="rule-list" id="rule-list" hidden></div>
    <div class="empty" id="rules-empty" hidden>暂无规则，点击"添加规则"创建</div>
    <div class="rule-hint" id="rules-hint">拖拽 ≡ 调整匹配优先级 · 停用或删除后即时生效</div>
  `;
  el("btn-add-rule").addEventListener("click", () => openEditor(null));
  el("btn-rule-cancel").addEventListener("click", closeEditor);
  el("btn-rule-save").addEventListener("click", saveRuleFromForm);
  el("rule-mode").querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      setSegmentedValue(el("rule-mode"), btn.dataset.value);
    });
  });
  makeRuleListSortable();
}

function renderRules() {
  const list = el("rule-list");
  list.innerHTML = "";
  el("rules-empty").hidden = rules.length > 0;
  list.hidden = rules.length === 0;
  for (const rule of rules) {
    const row = document.createElement("div");
    row.className = "rule-row" + (rule.enabled ? "" : " off");
    row.dataset.id = rule.id;
    row.innerHTML = `
      <span class="rule-drag-handle" aria-hidden="true">≡</span>
      <div class="rule-main">
        <div class="rule-name">${escapeHtml(rule.name)}</div>
        <div class="rule-summary">${escapeHtml(ruleSummary(rule))}</div>
      </div>
      <label class="switch">
        <input type="checkbox" class="rule-toggle" aria-label="启用规则 ${escapeHtml(rule.name)}" ${rule.enabled ? "checked" : ""}>
        <span class="slider"></span>
      </label>
      <div class="rule-actions">
        <button type="button" class="btn btn-secondary rule-edit">编辑</button>
        <button type="button" class="btn btn-danger rule-delete">删除</button>
      </div>
    `;
    row.querySelector(".rule-toggle").addEventListener("change", (e) =>
      toggleRule(rule.id, e.target.checked)
    );
    row.querySelector(".rule-edit").addEventListener("click", () => openEditor(rule));
    row.querySelector(".rule-delete").addEventListener("click", () => deleteRule(rule.id));
    list.appendChild(row);
  }
}

function makeRuleListSortable() {
  const list = el("rule-list");
  if (!list) return;
  Sortable.create(list, {
    animation: 150,
    draggable: ".rule-row",
    handle: ".rule-drag-handle",
    forceFallback: true,
    fallbackClass: "sortable-fallback",
    fallbackOnBody: true,
    ghostClass: "sortable-ghost",
    onEnd: async () => {
      const byId = new Map(rules.map((r) => [r.id, r]));
      const ordered = Array.from(list.querySelectorAll(".rule-row"))
        .map((row) => byId.get(row.dataset.id))
        .filter(Boolean);
      if (ordered.length === rules.length) {
        await persistRules(ordered);
        renderRules();
      }
    }
  });
}

async function refreshRules() {
  rules = await invoke("get_rules");
  renderRules();
}

async function persistRules(nextRules) {
  try {
    rules = await invoke("save_rules", { rules: nextRules });
    return true;
  } catch (error) {
    await alertBox(`保存规则失败：${String(error)}`, "无法保存规则");
    try {
      rules = await invoke("get_rules");
    } catch {
      // Retain existing memory snapshot if reload also fails.
    }
    return false;
  }
}

async function toggleRule(id, enabled) {
  const nextRules = rules.map((r) => (r.id === id ? { ...r, enabled } : r));
  await persistRules(nextRules);
  renderRules();
}

async function deleteRule(id) {
  const rule = rules.find((r) => r.id === id);
  if (!rule) return;
  if (!(await confirmBox(`确定删除规则"${rule.name}"？此操作不可恢复。`, "删除规则"))) return;
  const nextRules = rules.filter((r) => r.id !== id);
  await persistRules(nextRules);
  renderRules();
}

function openEditor(rule) {
  editingId = rule ? rule.id : null;
  el("rule-editor-title").textContent = rule ? "编辑规则" : "新建规则";
  el("rule-name").value = rule ? rule.name : "";
  el("rule-keywords").value = rule ? rule.keywords.join(", ") : "";
  el("rule-min").value = rule ? rule.min_length : 4;
  el("rule-max").value = rule ? rule.max_length : 8;
  const mode = rule ? rule.match_mode : "both";
  setSegmentedValue(el("rule-mode"), mode);
  el("rule-enabled").checked = rule ? rule.enabled : true;
  el("rule-editor").hidden = false;
}

function closeEditor() {
  el("rule-editor").hidden = true;
  editingId = null;
}

async function saveRuleFromForm() {
  const draft = editingId ? rules.find((r) => r.id === editingId) : null;
  const rule = draft ? { ...draft } : newRule();
  rule.name = el("rule-name").value.trim();
  rule.keywords = parseKeywords(el("rule-keywords").value);
  rule.min_length = parseInt(el("rule-min").value, 10) || 1;
  rule.max_length = parseInt(el("rule-max").value, 10) || 1;
  rule.match_mode = el("rule-mode").dataset.value || "both";
  rule.enabled = el("rule-enabled").checked;
  const error = validateRule(rule);
  if (error) {
    await alertBox(error, "无法保存规则");
    return;
  }
  const nextRules = draft
    ? rules.map((r) => (r.id === draft.id ? rule : r))
    : [...rules, rule];
  if (await persistRules(nextRules)) {
    closeEditor();
  }
  renderRules();
}

/* ---------- 设置页 ---------- */

function fillSettings() {
  if (!config) return;
  const { draft, password, resolvedTheme } = restoreSettingsState(
    config,
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
  el("set-server").value = draft.server;
  el("set-username").value = draft.username;
  el("set-password").value = draft.password;
  el("set-password").type = password.inputType;
  el("toggle-password").textContent = password.toggleLabel;
  el("toggle-password").setAttribute("aria-pressed", "false");
  el("set-topic").value = draft.topic;
  el("set-allow-insecure-http").checked = draft.allowInsecureHttp;
  setSegmentedValue(el("set-theme"), draft.themeMode);
  el("set-autostart").checked = draft.autoStart;
  el("set-autocopy").checked = draft.autoCopyOtp;
  document.documentElement.dataset.theme = resolvedTheme;
}

function restoreSavedSettings() {
  fillSettings();
}

function buildSettingsPage() {
  const page = el("page-settings");
  page.innerHTML = `
    <div class="page-title">设置</div>
    <div class="page-subtitle">配置 ntfy-Notifier 连接参数</div>
    <div class="card">
      <h3>连接</h3>
      <div class="field"><label for="set-server">服务器地址</label><input type="text" id="set-server" placeholder="https://..."></div>
      <div class="row">
        <div class="field"><label for="set-username">用户名</label><input type="text" id="set-username"></div>
        <div class="field">
          <label for="set-password">密码</label>
          <div class="password-wrap">
            <input type="password" id="set-password" autocomplete="off">
            <button type="button" class="password-toggle" id="toggle-password" aria-pressed="false">显示</button>
          </div>
        </div>
      </div>
      <div class="field"><label for="set-topic">主题</label><input type="text" id="set-topic" placeholder="your-topic"></div>
      <div class="switch-row">
        <label for="set-allow-insecure-http">允许远程不安全 HTTP</label>
        <label class="switch">
          <input type="checkbox" id="set-allow-insecure-http">
          <span class="slider"></span>
        </label>
      </div>
    </div>
    <div class="card">
      <h3>行为</h3>
      <div class="field">
        <label id="set-theme-label">界面主题</label>
        <div class="segmented" id="set-theme" data-value="system" role="group" aria-labelledby="set-theme-label">
          <button type="button" class="seg-btn" data-value="system" aria-pressed="true">跟随系统</button>
          <button type="button" class="seg-btn" data-value="light" aria-pressed="false">浅色</button>
          <button type="button" class="seg-btn" data-value="dark" aria-pressed="false">深色</button>
        </div>
      </div>
      <div class="switch-row">
        <label for="set-autostart">开机自启动</label>
        <label class="switch">
          <input type="checkbox" id="set-autostart">
          <span class="slider"></span>
        </label>
      </div>
      <div class="switch-row">
        <label for="set-autocopy">收到短信时自动复制验证码到剪贴板</label>
        <label class="switch">
          <input type="checkbox" id="set-autocopy">
          <span class="slider"></span>
        </label>
      </div>
    </div>
    <div class="toolbar" style="justify-content:flex-end">
      <button type="button" class="btn btn-secondary" id="btn-cancel">取消</button>
      <button type="button" class="btn btn-primary" id="btn-save">保存</button>
    </div>
  `;
  el("btn-cancel").addEventListener("click", restoreSavedSettings);
  el("toggle-password").addEventListener("click", () => {
    const input = el("set-password");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    el("toggle-password").textContent = show ? "隐藏" : "显示";
    el("toggle-password").setAttribute("aria-pressed", show ? "true" : "false");
  });
  el("btn-save").addEventListener("click", async () => {
    const themeMode = el("set-theme").dataset.value || "system";
    const next = {
      ...config,
      server: el("set-server").value.trim(),
      username: el("set-username").value.trim(),
      password: el("set-password").value,
      topic: el("set-topic").value.trim(),
      allow_insecure_http: el("set-allow-insecure-http").checked,
      theme_mode: themeMode,
      auto_start: el("set-autostart").checked,
      auto_copy_otp: el("set-autocopy").checked
    };
    const insecureHttpAction = getInsecureHttpSaveAction(
      next.server,
      next.allow_insecure_http
    );
    if (insecureHttpAction === "blocked") {
      await alertBox(
        "远程 HTTP 会以明文传输通知正文和连接凭据。请改用 HTTPS，或先开启“允许远程不安全 HTTP”。",
        "无法保存不安全连接"
      );
      return;
    }
    if (insecureHttpAction === "confirm") {
      if (!(await confirmBox(
        "远程 HTTP 会以明文传输通知正文、用户名和密码，可能被同一网络中的其他人窃取。确定仍要保存吗？",
        "确认使用不安全 HTTP"
      ))) return;
    }
    if (requiresConfigOverwriteConfirmation(configLoadFailed)) {
      if (!(await confirmBox(
        "当前磁盘配置无法读取。继续保存会覆盖已保留的原配置，并以当前表单内容（包括密码）作为新配置。确定要覆盖吗？",
        "确认覆盖原配置"
      ))) return;
    }
    try {
      config = await invoke("save_config", { config: next });
      configLoadFailed = false;
      applyTheme();
    } catch (error) {
      await alertBox(`保存失败：${String(error)}`, "无法保存设置");
    }
  });
  el("set-theme").querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      setSegmentedValue(el("set-theme"), btn.dataset.value);
      // 即时预览主题
      document.documentElement.dataset.theme = resolveTheme(
        btn.dataset.value,
        window.matchMedia("(prefers-color-scheme: dark)").matches
      );
    });
  });
}

function buildAboutPage() {
  const page = el("page-about");
  const about = aboutContent(isMobile, appVersion);
  page.innerHTML = `
    <div class="page-title">ntfy-Notifier</div>
    <div class="page-subtitle">${escapeHtml(about.version)}</div>
    <div class="card">
      <p>${escapeHtml(about.blurb)}</p>
      <p style="margin-top:8px"><a href="${PROJECT_URL}" id="about-project-link" rel="noopener noreferrer">${PROJECT_URL}</a></p>
    </div>
  `;
  el("about-project-link").addEventListener("click", async (event) => {
    event.preventDefault();
    try {
      await openUrl(PROJECT_URL);
    } catch {
      await alertBox("无法打开项目地址。", "打开链接失败");
    }
  });
}

/* ---------- 初始化 ---------- */

async function init() {
  let configLoadError = null;
  try {
    config = await invoke("get_config");
  } catch (error) {
    config = createDefaultConfig();
    configLoadFailed = true;
    configLoadError = error;
  }
  uiState = await invoke("get_ui_state");
  isMobile = await invoke("is_mobile");
  appVersion = await invoke("app_version");
  document.documentElement.dataset.mobile = isMobile ? "true" : "false";
  applyTheme();
  buildNav();
  buildPushPage();
  buildRulesPage();
  buildSettingsPage();
  buildAboutPage();
  if (isMobile) {
    historyPoller = createHistoryPoller({
      isActive: () => currentPage === "push" && document.visibilityState === "visible",
      readRevision: () => invoke("get_history_revision"),
      refresh: refreshPush,
      reportError: (error) => console.error("history revision poll failed", error)
    });
    document.addEventListener("visibilitychange", () => historyPoller.sync());
  }
  switchPage("push");

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);

  await listen("navigate", (e) => switchPage(e.payload));
  if (isMobile) {
    historyPoller.start();
  } else {
    await listen("history-updated", () => { if (currentPage === "push") refreshPush(); });
  }

  if (configLoadError != null) {
    await alertBox(
      `配置读取失败，原配置文件已保留且订阅未启动。请检查后重新保存设置：${String(configLoadError)}`,
      "无法读取配置"
    );
  }
}

init().catch((e) => console.error(e));
