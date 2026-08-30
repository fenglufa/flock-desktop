<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
import {
  fetchSettingsModels,
  updateModelProvider,  deleteModelProvider,
  fetchModelsCatalog,
  addModelProvider,
  addCustomModelProvider,
  discoverModelModels,
  type ModelProviderInfo,
  type CatalogProvider,
  type DiscoveredModel,
} from "../api";

const loading = ref(true);
const error = ref("");
const providers = ref<ModelProviderInfo[]>([]);
const catalog = ref<CatalogProvider[]>([]);

/** 当前展开的添加流程：null | "provider" | "custom"。 */
const addFlow = ref<"provider" | "custom" | null>(null);
const adding = ref(false);

// —— 添加提供方（下拉）表单 ——
const addProviderSel = ref("");
const addProviderKey = ref("");

// —— 添加自定义提供方表单 ——
const cusProvider = ref("");
const cusName = ref("");
const cusBaseUrl = ref("");
const cusApi = ref("openai-completions");
const cusKey = ref("");
const cusModels = ref<{ id: string; name: string }[]>([]);
const discovering = ref(false);
const discoveredModels = ref<DiscoveredModel[]>([]);
const addModelOpen = ref(false);
const addModelId = ref("");
const addModelName = ref("");
// 手动添加的模型（用于在网格中显示直至删除），与 cusModels 一致但独立记录来源。
const manualModels = ref<{ id: string; name: string }[]>([]);
// 模型目录网格候选：手动 + 获取到的，去重；selected 反映是否在 cusModels。
const modelGrid = computed(() => {
  const map = new Map<string, { id: string; name: string; source: string }>();
  for (const m of manualModels.value) map.set(m.id, { id: m.id, name: m.name, source: "manual" });
  for (const m of discoveredModels.value) {
    if (!map.has(m.id)) map.set(m.id, { id: m.id, name: m.name ?? m.id, source: "discovered" });
  }
  return [...map.values()].map((m) => ({
    ...m,
    selected: cusModels.value.some((c) => c.id === m.id),
  }));
});
const PROTOCOLS = [
  { value: "openai-completions", label: "openai-completions" },
  { value: "openai-responses", label: "openai-responses" },
  { value: "anthropic-messages", label: "anthropic-messages" },
];

// —— 编辑（更新 API Key / 删除） ——
const editingRef = ref<string | null>(null);
const editKey = ref("");
const editTarget = ref<ModelProviderInfo | null>(null);
const editName = ref("");
const editBaseUrl = ref("");
const editApi = ref("openai-completions");
const deleteTarget = ref<ModelProviderInfo | null>(null);

async function refresh() {
  loading.value = true;
  error.value = "";
  try {
    const r = await fetchSettingsModels();
    if (r.ok) providers.value = r.providers;
  } catch (e) {
    error.value = `读取模型管理失败：${String(e)}`;
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  await refresh();
  try {
    const c = await fetchModelsCatalog();
    if (c.ok) catalog.value = c.providers;
  } catch {
    catalog.value = [];
  }
});

function openAdd(flow: "provider" | "custom") {
  error.value = "";
  addFlow.value = addFlow.value === flow ? null : flow;
}

// —— 添加提供方 ——
async function confirmAddProvider() {
  if (!addProviderSel.value) return;
  adding.value = true;
  error.value = "";
  try {
    await addModelProvider(addProviderSel.value, addProviderKey.value.trim());
    addFlow.value = null;
    addProviderSel.value = "";
    addProviderKey.value = "";
    await refresh();
  } catch (e) {
    error.value = `添加提供方失败：${String(e)}`;
  } finally {
    adding.value = false;
  }
}

// —— 添加自定义提供方 ——
async function fetchAvailableModels() {
  const isEdit = !!editTarget.value;
  const baseUrl = (isEdit ? editBaseUrl.value : cusBaseUrl.value).trim();
  const api = isEdit ? editApi.value : cusApi.value;
  const key = isEdit ? editKey.value : cusKey.value;
  if (!baseUrl) {
    error.value = "请先填写 API 地址";
    return;
  }
  discovering.value = true;
  error.value = "";
  try {
    const r = await discoverModelModels({ baseURL: baseUrl, apiKey: key, api });
    if (r.ok) {
      discoveredModels.value = r.models ?? [];
      if (!discoveredModels.value.length) error.value = "该端点未返回任何模型。";
    } else {
      error.value = "获取可用模型失败（后端可能未注册该协议）。";
    }
  } catch (e) {
    error.value = `获取可用模型失败：${String(e)}`;
  } finally {
    discovering.value = false;
  }
}
function toggleDiscovered(m: DiscoveredModel) {
  const i = cusModels.value.findIndex((x) => x.id === m.id);
  if (i >= 0) cusModels.value.splice(i, 1);
  else cusModels.value.push({ id: m.id, name: m.name ?? m.id });
}
function openAddModel() {
  addModelOpen.value = !addModelOpen.value;
  addModelId.value = "";
  addModelName.value = "";
}
function addManualModel() {
  const id = addModelId.value.trim();
  if (!id) return;
  const name = addModelName.value.trim() || id;
  if (!cusModels.value.some((c) => c.id === id)) {
    cusModels.value.push({ id, name });
    manualModels.value.push({ id, name });
  }
  addModelId.value = "";
  addModelName.value = "";
  addModelOpen.value = false;
}
function removeCustomModel(m: { id: string }) {
  cusModels.value = cusModels.value.filter((c) => c.id !== m.id);
  manualModels.value = manualModels.value.filter((c) => c.id !== m.id);
}

async function confirmAddCustom() {
  adding.value = true;
  error.value = "";
  try {
    await addCustomModelProvider({
      provider: cusProvider.value.trim(),
      displayName: cusName.value.trim(),
      baseURL: cusBaseUrl.value.trim(),
      api: cusApi.value,
      apiKey: cusKey.value.trim(),
      models: cusModels.value.map((m) => m.id),
    });
    addFlow.value = null;
    cusProvider.value = "";
    cusName.value = "";
    cusBaseUrl.value = "";
    cusApi.value = "openai-completions";
    cusKey.value = "";
    cusModels.value = [];
    discoveredModels.value = [];
    await refresh();
  } catch (e) {
    error.value = `创建提供方失败：${String(e)}`;
  } finally {
    adding.value = false;
  }
}

// —— 编辑 / 删除 ——
function startEdit(p: ModelProviderInfo) {
  error.value = "";
  editingRef.value = editingRef.value === p.apiKeyRef ? null : p.apiKeyRef;
  editTarget.value = p;
  editName.value = p.displayName ?? "";
  editBaseUrl.value = p.baseURL ?? "";
  editApi.value = p.api ?? "openai-completions";
  editKey.value = "";
  cusModels.value = (p.models ?? []).map((m) => ({ id: m.id, name: m.name ?? m.id }));
  manualModels.value = (p.models ?? []).map((m) => ({ id: m.id, name: m.name ?? m.id }));
  discoveredModels.value = [];
}
async function confirmEdit() {
  const t = editTarget.value;
  if (!t) return;
  adding.value = true;
  error.value = "";
  try {
    await updateModelProvider(t.provider, {
      displayName: editName.value.trim(),
      baseURL: editBaseUrl.value.trim(),
      api: editApi.value,
      apiKey: editKey.value.trim(),
      models: cusModels.value.map((m) => m.id),
    });
    editingRef.value = null;
    editTarget.value = null;
    await refresh();
  } catch (e) {
    error.value = `更新 ${t.displayName} 失败：${String(e)}`;
  } finally {
    adding.value = false;
  }
}
async function confirmDelete(p: ModelProviderInfo) {
  deleteTarget.value = p;
}
async function doDelete() {
  const target = deleteTarget.value;
  if (!target) return;
  adding.value = true;
  error.value = "";
  deleteTarget.value = null;
  try {
    await deleteModelProvider(target.provider);
    await refresh();
  } catch (e) {
    error.value = `删除失败：${String(e)}`;
  } finally {
    adding.value = false;
  }
}

function shortName(p: ModelProviderInfo): string {
  if (p.provider === "deepseek-official") return "DeepSeek（官方）";
  return p.displayName ?? p.provider;
}
</script>

<template>
  <div class="models-settings">
    <div class="ms-head">
      <h3>模型管理</h3>
      <p class="ms-sub">管理已添加的模型提供方；每个提供方需配置 API Key。</p>
    </div>

    <div v-if="error" class="ms-error">{{ error }}</div>
    <div v-if="loading" class="hint">正在读取…</div>

    <template v-if="!loading">
      <!-- 已配置 provider 列表 -->
      <div v-if="providers.length" class="ms-list">
        <div v-for="p in providers" :key="p.provider" class="ms-card">
          <div class="ms-row">
            <div class="ms-info">
              <div class="ms-name">{{ shortName(p) }}</div>
              <div class="ms-url" :title="p.baseURL">{{ p.baseURL || "—" }}</div>
            </div>
            <div class="ms-actions">
              <span class="ms-status" :class="{ ok: p.apiKeyConfigured }">
                {{ p.apiKeyConfigured ? "已配置" : "未配置" }}
              </span>
              <button type="button" class="ms-btn" @click="startEdit(p)">编辑</button>
              <button type="button" class="ms-btn danger" @click="confirmDelete(p)">删除</button>
            </div>
          </div>
          <!-- 编辑展开行：展示完整信息 -->
          <div v-if="editingRef === p.apiKeyRef" class="ms-edit">
            <div class="ms-fld">
              <label>Provider ID</label>
              <input :value="p.provider" disabled />
            </div>
            <div class="ms-fld">
              <label>显示名称</label>
              <input v-model="editName" />
            </div>
            <div class="ms-fld">
              <label>API 地址</label>
              <input v-model="editBaseUrl" placeholder="https://…" spellcheck="false" />
            </div>
            <div class="ms-fld">
              <label>API 协议</label>
              <select v-model="editApi">
                <option v-for="pr in PROTOCOLS" :key="pr.value" :value="pr.value">{{ pr.label }}</option>
              </select>
            </div>
            <div class="ms-fld">
              <label>API 密钥</label>
              <input v-model="editKey" type="password" placeholder="留空不修改，或粘贴新密钥…" spellcheck="false" />
            </div>
            <div class="ms-fld">
              <div class="ms-modelhead">
                <span class="ms-model-title">模型目录</span>
                <span class="ms-model-actions-inline">
                  <button type="button" class="ms-btn" :disabled="discovering" @click="fetchAvailableModels">
                    {{ discovering ? "获取中…" : "获取可用模型" }}
                  </button>
                  <button type="button" class="ms-btn" @click="openAddModel">添加模型</button>
                </span>
              </div>
              <div v-if="modelGrid.length" class="ms-grid">
                <div
                  v-for="m in modelGrid"
                  :key="m.id"
                  class="ms-cell"
                  :class="{ selected: m.selected }"
                  @click="toggleDiscovered({ id: m.id, name: m.name })"
                >
                  <span class="ms-cell-check">{{ m.selected ? "☑" : "☐" }}</span>
                  <span class="ms-cell-id">{{ m.id }}</span>
                  <span v-if="m.name && m.name !== m.id" class="ms-cell-name">{{ m.name }}</span>
                  <button
                    v-if="m.source === 'manual'"
                    type="button"
                    class="ms-cell-del"
                    title="删除"
                    @click.stop="removeCustomModel(m)"
                  >✕</button>
                </div>
              </div>
              <div v-else class="ms-model-empty">尚未选择模型。</div>
            </div>
            <div class="ms-form-actions">
              <button type="button" class="ms-btn primary" :disabled="adding" @click="confirmEdit">保存</button>
              <button type="button" class="ms-btn" @click="editingRef = null">取消</button>
            </div>
          </div>
        </div>
      </div>

      <div v-else-if="!addFlow" class="hint">
        尚未添加任何提供方。点击下方“添加提供方”从目录选择，或“添加自定义提供方”手动配置。
      </div>

      <!-- 添加操作：位于列表下方 -->
      <div class="ms-addbar">
        <button type="button" class="ms-btn" @click="openAdd('provider')">
          + 添加提供方
        </button>
        <button type="button" class="ms-btn" @click="openAdd('custom')">
          + 添加自定义提供方
        </button>
      </div>

      <!-- 添加提供方（下拉）表单 -->
      <div v-if="addFlow === 'provider'" class="ms-form">
        <div class="ms-fld">
          <label>提供方</label>
          <select v-model="addProviderSel">
            <option value="">请选择提供方…</option>
            <option v-for="c in catalog" :key="c.provider" :value="c.provider">
              {{ c.displayName }}
            </option>
          </select>
        </div>
        <div class="ms-fld">
          <label>API 密钥</label>
          <input v-model="addProviderKey" type="password" placeholder="输入密钥…" spellcheck="false" />
        </div>
        <div class="ms-form-actions">
          <button type="button" class="ms-btn primary" :disabled="adding || !addProviderSel" @click="confirmAddProvider">
            保存
          </button>
          <button type="button" class="ms-btn" @click="addFlow = null">取消</button>
        </div>
      </div>

      <!-- 添加自定义提供方表单 -->
      <div v-if="addFlow === 'custom'" class="ms-form">
        <div class="ms-fld">
          <label>Provider ID</label>
          <input v-model="cusProvider" placeholder="以小写字母开头，如 acme-gateway" spellcheck="false" />
        </div>
        <div class="ms-fld">
          <label>显示名称</label>
          <input v-model="cusName" placeholder="如 Acme Gateway" />
        </div>
        <div class="ms-fld">
          <label>API 地址</label>
          <input v-model="cusBaseUrl" placeholder="https://…" spellcheck="false" />
        </div>
        <div class="ms-fld">
          <label>API 协议</label>
          <select v-model="cusApi">
            <option v-for="p in PROTOCOLS" :key="p.value" :value="p.value">{{ p.label }}</option>
          </select>
        </div>
        <div class="ms-fld">
          <label>API 密钥</label>
          <input v-model="cusKey" type="password" placeholder="输入密钥…" spellcheck="false" />
        </div>

        <!-- 模型目录 -->
        <div class="ms-fld">
          <div class="ms-modelhead">
            <span class="ms-model-title">模型目录</span>
            <span class="ms-model-actions-inline">
              <button type="button" class="ms-btn" :disabled="discovering" @click="fetchAvailableModels">
                {{ discovering ? "获取中…" : "获取可用模型" }}
              </button>
              <button type="button" class="ms-btn" @click="openAddModel">添加模型</button>
            </span>
          </div>

          <!-- 模型目录网格：手动 + 获取到的，直接勾选，勾选状态即反映于方格 -->
          <div v-if="modelGrid.length" class="ms-grid">
            <div
              v-for="m in modelGrid"
              :key="m.id"
              class="ms-cell"
              :class="{ selected: m.selected }"
              @click="toggleDiscovered({ id: m.id, name: m.name })"
            >
              <span class="ms-cell-check">{{ m.selected ? "☑" : "☐" }}</span>
              <span class="ms-cell-id">{{ m.id }}</span>
              <span v-if="m.name && m.name !== m.id" class="ms-cell-name">{{ m.name }}</span>
              <button
                v-if="m.source === 'manual'"
                type="button"
                class="ms-cell-del"
                title="删除"
                @click.stop="removeCustomModel(m)"
              >✕</button>
            </div>
          </div>
          <div v-else-if="!addModelOpen" class="ms-model-empty">尚未添加模型。可从端点获取，或手动添加。</div>

          <!-- 手动添加模型行 -->
          <div v-if="addModelOpen" class="ms-addmodel">
            <div class="ms-addmodel-row">
              <input v-model="addModelId" placeholder="模型 ID" spellcheck="false" class="ms-input" />
              <input v-model="addModelName" placeholder="显示名称（可选）" class="ms-input" />
            </div>
            <div class="ms-addmodel-actions">
              <button type="button" class="ms-btn primary" :disabled="!addModelId.trim()" @click="addManualModel">
                确定
              </button>
              <button type="button" class="ms-btn" @click="addModelOpen = false">取消</button>
            </div>
          </div>
        </div>
        <div class="ms-form-actions">
          <button
            type="button"
            class="ms-btn primary"
            :disabled="adding || !cusProvider || !cusBaseUrl || !cusModels.length"
            @click="confirmAddCustom"
          >
            创建提供方
          </button>
          <button type="button" class="ms-btn" @click="addFlow = null">取消</button>
        </div>
      </div>

    </template>

    <!-- 删除确认弹窗 -->
    <div v-if="deleteTarget" class="ms-modal">
      <div class="ms-modal-box">
        <h3>删除提供方</h3>
        <p>确定删除「{{ deleteTarget.displayName }}」？该操作会移除其配置与 API 密钥。</p>
        <div class="ms-modal-actions">
          <button type="button" class="ms-btn primary danger" :disabled="adding" @click="doDelete">
            删除
          </button>
          <button type="button" class="ms-btn" @click="deleteTarget = null">取消</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.models-settings { padding: 22px 26px; overflow: auto; height: 100%; }
.ms-head { margin-bottom: 16px; }
.ms-head h3 { font-size: 17px; font-weight: 700; margin: 0 0 4px; }
.ms-sub { font-size: 12.5px; color: var(--muted); margin: 0; }
.ms-error { background: rgba(240, 113, 120, 0.12); color: var(--rose); border: 1px solid rgba(240, 113, 120, 0.3); border-radius: 10px; padding: 10px 14px; font-size: 12.5px; margin-bottom: 14px; }
.ms-addbar { display: flex; gap: 10px; margin-bottom: 16px; flex-wrap: wrap; }
.ms-btn { background: var(--ctrl-bg); border: 1px solid var(--ctrl-border); color: var(--text); font: inherit; font-size: 12.5px; padding: 7px 14px; border-radius: 5px; cursor: pointer; }
.ms-btn:hover { background: var(--ctrl-bg-hover); }
.ms-btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.ms-btn.primary:hover { opacity: .9; }
.ms-btn.danger:hover { border-color: var(--rose); color: var(--rose); }
.ms-btn:disabled { opacity: .5; cursor: default; }
.ms-form { border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 16px; background: var(--bg-list); }
.ms-fld { margin-bottom: 12px; }
.ms-fld label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 4px; }
.ms-fld input, .ms-fld select { width: 100%; background: var(--field-bg); border: 1px solid var(--ctrl-border); border-radius: 5px; color: var(--text); font: inherit; font-size: 13px; padding: 8px 10px; outline: none; }
.ms-fld input:focus, .ms-fld select:focus { border-color: var(--accent); }
.ms-form-actions { display: flex; gap: 10px; margin-top: 6px; }
.ms-list { display: flex; flex-direction: column; gap: 10px; }
.ms-card { background: var(--bg-list); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
.ms-row { display: flex; align-items: center; gap: 16px; padding: 14px 16px; }
.ms-info { flex: 1; min-width: 0; }
.ms-name { font-size: 14px; font-weight: 600; }
.ms-url { font-size: 11.5px; color: var(--dim); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 420px; }
.ms-actions { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
.ms-status { font-size: 11.5px; color: var(--amber); background: rgba(245,185,66,.12); padding: 3px 8px; border-radius: 4px; }
.ms-status.ok { color: var(--green); background: rgba(61,214,140,.12); }
.ms-edit { border-top: 1px solid var(--border); padding: 12px 16px; }
.ms-edit-row { display: flex; gap: 10px; }
.ms-input { flex: 1; background: var(--field-bg); border: 1px solid var(--ctrl-border); border-radius: 5px; color: var(--text); font: inherit; font-size: 13px; padding: 8px 10px; outline: none; }
.ms-input:focus { border-color: var(--accent); }
.hint { color: var(--muted); font-size: 13px; padding: 16px; }
.ms-modal { position: fixed; inset: 0; background: rgba(0,0,0,.5); display: grid; place-items: center; z-index: 80; }
.ms-modal-box { width: 360px; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 12px; padding: 20px; color: var(--text); }
.ms-modal-box h3 { font-size: 16px; margin: 0 0 8px; }
.ms-modal-box p { font-size: 13px; color: var(--muted); line-height: 1.6; margin: 0 0 18px; }
.ms-modal-actions { display: flex; gap: 10px; }
.ms-btn.danger.primary { background: var(--rose); border-color: var(--rose); color: #fff; }
.ms-modelhead { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 6px; }
.ms-model-title { font-size: 12px; color: var(--muted); }
.ms-model-actions-inline { display: flex; gap: 8px; }
.ms-models { display: flex; flex-direction: column; gap: 4px; }
.ms-model { display: flex; align-items: center; gap: 8px; background: var(--bg-elev); border: 1px solid var(--ctrl-border); border-radius: 5px; padding: 6px 10px; font-size: 12.5px; }
.ms-model-id { color: var(--text); font-weight: 500; }
.ms-model-name { color: var(--dim); }
.ms-del { border: 0; background: none; color: var(--dim); font-size: 12px; cursor: pointer; margin-left: auto; padding: 0 2px; }
.ms-del:hover { color: var(--rose); }
.ms-model-empty { font-size: 12px; color: var(--dim); padding: 4px 0; }
.ms-discovered { margin-top: 8px; border: 1px solid var(--ctrl-border); border-radius: 6px; max-height: 180px; overflow: auto; background: var(--bg-elev); }
.ms-discovered-item { display: flex; align-items: center; gap: 8px; padding: 7px 10px; cursor: pointer; font-size: 12.5px; border-bottom: 1px solid var(--border); }
.ms-discovered-item:last-child { border-bottom: none; }
.ms-discovered-item:hover { background: var(--ctrl-bg-hover); }
.ms-discovered-item.picked { background: var(--soft); }
.ms-check { color: var(--accent); width: 14px; }
.ms-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; margin-top: 6px; }
.ms-cell { display: flex; align-items: center; gap: 6px; border: 1px solid var(--ctrl-border); border-radius: 7px; padding: 8px 10px; cursor: pointer; background: var(--bg-elev); }
.ms-cell:hover { background: var(--ctrl-bg-hover); }
.ms-cell.selected { background: var(--soft); border-color: var(--accent); }
.ms-cell-check { color: var(--accent); width: 14px; flex-shrink: 0; }
.ms-cell-id { font-size: 12.5px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ms-cell-name { font-size: 11px; color: var(--dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ms-cell-del { border: 0; background: none; color: var(--dim); font-size: 12px; cursor: pointer; margin-left: auto; padding: 0 2px; flex-shrink: 0; }
.ms-cell-del:hover { color: var(--rose); }
.ms-addmodel { margin-top: 8px; border-top: 1px solid var(--border); padding-top: 10px; }
.ms-addmodel-row { display: flex; gap: 8px; }
.ms-addmodel-actions { display: flex; gap: 8px; margin-top: 8px; }
</style>
