<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick, reactive } from "vue";
import { invoke, Channel } from "@tauri-apps/api/core";
import { views, type NavMode, type ListItem } from "./data";
import { useRuntimeStatus, openLogDir, quitApp } from "../runtime";
import SettingsNav from "./settings/SettingsNav.vue";
import SettingsView from "./settings/SettingsView.vue";
import {
  listConversations,
  createConversation,
  renameConversation,
  setConversationWorkspace,
  setConversationPinned,
  abortConversation,
  stopMessageStream,
  listMessages,
  sendMessageStreaming,
  fetchConfig,
  fetchCatalog,
  fetchSessionModel,
  fetchSessionPermission,
  fetchPresets,
  fetchWorkspaces,
  fetchCommands,
  fetchSkills,
  type SkillInfo,
  fetchSubagents,
  type SubagentInfo,
  fetchSubagentTrajectory,
  type SubagentTrajectory,
  fetchDir,
  uploadAttachment,
  fetchPendingApprovals,
  decideApproval,
  type PendingApproval,
  fetchPendingQuestions,
  submitQuestionAnswers,
  type PendingQuestion,
  type UserQuestion,
  selectSessionModel,
  setSessionPermission,
  type Conversation,
  type FlockMessage,
  type ModelSelection,
  type FlockConfig,
  type ModelCatalog,
  type AgentPresetInfo,
  type AgentWorkspaceInfo,
  type FlockCommand,
  type AgentInfo,
  fetchAgents,
  createAgent,
  updateAgent,
  deleteAgent,
  createDm,
  fetchMe,
  updateMe,
  type UserInfo,
  type ChannelInfo,
  type ChannelMember,
  type ChannelMessage,
  fetchChannels,
  createChannel,
  deleteChannel,
  fetchChannelDetail,
  fetchChannelMessages,
  postChannelMessage,
  addChannelMember,
  removeChannelMember,
  type DmInfo,
  type DmMessage,
  fetchDms,
  deleteDm,
  fetchDmMessages,
  postDmMessage,
  type KnowledgeDoc,
  fetchKnowledgeDocs,
  createKnowledgeDoc,
  updateKnowledgeDoc,
  deleteKnowledgeDoc,
  type BoardInfo,
  type BoardTask,
  fetchBoards,
  createBoard,
  deleteBoard,
  fetchBoardTasks,
  createBoardTask,
  updateBoardTask,
  deleteBoardTask,
} from "./api";

const runtime = useRuntimeStatus();
const chatEl = ref<HTMLElement | null>(null);

/** 把消息区滚动到底部（发送、流式增量、加载历史后调用），让最新内容始终可见。 */
function scrollChatToBottom() {
  if (!chatEl.value) return;
  // .chat 的滚动容器是父级 .content（overflow:auto）；滚动它并尽量对齐 chat 底部。
  const wrap = chatEl.value.parentElement;
  const scroller = wrap && wrap.classList.contains("content") ? wrap : chatEl.value;
  scroller.scrollTop = scroller.scrollHeight;
}

const mode = ref<NavMode>("inbox");
const inboxStarted = ref(false);
const homeInput = ref("");
const composerInput = ref("");
const userMenuOpen = ref(false);
// 设置页（三栏）：settingsOpen 切中间栏与主区；settingsSection 驱动右侧详情。
const settingsOpen = ref(false);
const settingsSection = ref("general");
const sessionTitle = ref("");

// 真实后端数据（inbox 对话）
const conversations = ref<Conversation[]>([]);
const activeConvId = ref<string | null>(null);

// —— 多 Agent 协作平台：Agent 成员（一级身份）——
const agents = ref<AgentInfo[]>([]);
const activeAgentId = ref<string | null>(null);
/** agents 页是否处于“新建/编辑”编辑态（null=详情浏览；''=新建；id=编辑该 Agent）。 */
const agentEditing = ref<string | null>(null);
const agentForm = reactive({
  name: "",
  description: "",
  provider: "deepseek-official",
  model: "deepseek-v4-flash",
  abilities: "",
  prompt: "",
  avatar: "",
  systemPrompt: "",
});
const agentFormError = ref("");
const agentFormBusy = ref(false);
const currentUser = ref<UserInfo | null>(null);
const agentsError = ref("");

// —— 个人资料编辑 ——
const profileOpen = ref(false);
const profileBusy = ref(false);
const profileError = ref("");
const profileForm = reactive({ nickname: "", bio: "", avatar: "" });

function openProfile() {
  userMenuOpen.value = false;
  profileError.value = "";
  const u = currentUser.value;
  profileForm.nickname = u?.nickname ?? "";
  profileForm.bio = u?.bio ?? "";
  profileForm.avatar = u?.avatar ?? "";
  profileOpen.value = true;
}
function closeProfile() {
  profileOpen.value = false;
  profileError.value = "";
}
async function saveProfile() {
  const nickname = profileForm.nickname.trim();
  if (!nickname) {
    profileError.value = "昵称不能为空";
    return;
  }
  profileBusy.value = true;
  profileError.value = "";
  try {
    const r = await updateMe({
      nickname,
      bio: profileForm.bio.trim(),
      avatar: profileForm.avatar.trim(),
    });
    if (r.ok) {
      currentUser.value = r.user;
      profileOpen.value = false;
    }
  } catch (e) {
    profileError.value = `保存失败：${String(e)}`;
  } finally {
    profileBusy.value = false;
  }
}
/** 头像渲染：有 avatar 显示 emoji/URL，否则昵称首字。 */
function userAvatarText(): string {
  const u = currentUser.value;
  if (u?.avatar) return u.avatar;
  return (u?.nickname || "你").slice(0, 1).toUpperCase();
}
function userName(): string {
  return currentUser.value?.nickname || "你";
}

async function refreshAgents() {
  try {
    const r = await fetchAgents();
    agents.value = r.ok ? r.agents : [];
    agentsError.value = "";
    // 若当前选中的 Agent 已被删除，自动清空选中态。
    if (activeAgentId.value && !agents.value.some((a) => a.id === activeAgentId.value)) {
      activeAgentId.value = null;
    }
  } catch (e) {
    agentsError.value = `读取 Agent 列表失败：${String(e)}`;
  }
}

const activeAgent = computed<AgentInfo | null>(() => {
  if (!activeAgentId.value) return null;
  return agents.value.find((a) => a.id === activeAgentId.value) ?? null;
});

function startAgentCreate() {
  agentEditing.value = "";
  Object.assign(agentForm, {
    name: "",
    description: "",
    provider: "deepseek-official",
    model: "deepseek-v4-flash",
    abilities: "",
    prompt: "",
    avatar: "",
    systemPrompt: "",
  });
  agentFormError.value = "";
}

function startAgentEdit() {
  const a = activeAgent.value;
  if (!a) return;
  agentEditing.value = a.id;
  Object.assign(agentForm, {
    name: a.name,
    description: a.description,
    provider: a.provider,
    model: a.model,
    abilities: (a.abilities ?? []).join(", "),
    prompt: a.prompt,
    avatar: a.avatar,
    systemPrompt: a.systemPrompt,
  });
  agentFormError.value = "";
}

function cancelAgentEdit() {
  agentEditing.value = null;
  agentFormError.value = "";
}

/** 能力标签：逗号/顿号分隔 → 数组。 */
function parseAbilities(v: string): string[] {
  return v
    .split(/[,，、]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function saveAgent() {
  const name = agentForm.name.trim();
  if (!name) {
    agentFormError.value = "请填写 Agent 名称";
    return;
  }
  agentFormBusy.value = true;
  agentFormError.value = "";
  const body = {
    name,
    description: agentForm.description.trim(),
    provider: agentForm.provider.trim() || "deepseek-official",
    model: agentForm.model.trim() || "deepseek-v4-flash",
    abilities: parseAbilities(agentForm.abilities),
    prompt: agentForm.prompt,
    avatar: agentForm.avatar.trim(),
    systemPrompt: agentForm.systemPrompt,
  };
  try {
    if (agentEditing.value === "") {
      const r = await createAgent(body);
      if (r.ok) {
        activeAgentId.value = r.agent.id;
        agentEditing.value = null;
        await refreshAgents();
      }
    } else if (agentEditing.value) {
      const r = await updateAgent(agentEditing.value, body);
      if (r.ok) {
        activeAgentId.value = r.agent.id;
        agentEditing.value = null;
        await refreshAgents();
      }
    }
  } catch (e) {
    agentFormError.value = `保存失败：${String(e)}`;
  } finally {
    agentFormBusy.value = false;
  }
}

async function removeActiveAgent() {
  const a = activeAgent.value;
  if (!a) return;
  if (!confirm(`删除 Agent「${a.name}」？该操作不可撤销。`)) return;
  agentFormBusy.value = true;
  agentFormError.value = "";
  try {
    await deleteAgent(a.id);
    activeAgentId.value = null;
    await refreshAgents();
  } catch (e) {
    agentFormError.value = `删除失败：${String(e)}`;
  } finally {
    agentFormBusy.value = false;
  }
}

/** 从 Agent 详情页发起私信（DM）：打开或创建与该 Agent 的私信会话。 */
async function startDmWith(agent: AgentInfo) {
  try {
    const r = await createDm({ agentId: agent.id });
    if (r.ok) {
      await refreshDms();
      activeDmId.value = r.dm.id;
      mode.value = "dms";
      void openDm(r.dm.id);
    }
  } catch (e) {
    console.error("create dm failed:", e);
  }
}

// —— 多 Agent 协作平台：私信（DM，用户与单个 Agent 的私聊会话）——
const dms = ref<DmInfo[]>([]);
const activeDmId = ref<string | null>(null);
const dmMsgs = ref<DmMessage[]>([]);
const dmInput = ref("");
const dmsError = ref("");
/** 私信消息轮询定时器（Agent 异步回复后刷新可见）。 */
let dmPollTimer: ReturnType<typeof setInterval> | null = null;
const activeDm = computed<DmInfo | null>(() => {
  if (!activeDmId.value) return null;
  return dms.value.find((d) => d.id === activeDmId.value) ?? null;
});
/** 当前 DM 对端的 Agent。 */
const activeDmAgent = computed<AgentInfo | null>(() => {
  const dm = activeDm.value;
  if (!dm) return null;
  return agents.value.find((a) => a.id === dm.agentId) ?? null;
});

async function refreshDms() {
  try {
    const r = await fetchDms();
    dms.value = r.ok ? r.dms : [];
    dmsError.value = "";
    if (activeDmId.value && !dms.value.some((d) => d.id === activeDmId.value)) {
      activeDmId.value = null;
      dmMsgs.value = [];
    }
  } catch (e) {
    dmsError.value = `读取私信列表失败：${String(e)}`;
  }
}

async function openDm(id: string) {
  activeDmId.value = id;
  dmMsgs.value = [];
  try {
    const r = await fetchDmMessages(id);
    if (r.ok) dmMsgs.value = r.messages;
  } catch (e) {
    dmsError.value = `打开私信失败：${String(e)}`;
  }
}

async function refreshDmMessages() {
  if (!activeDmId.value) return;
  try {
    const r = await fetchDmMessages(activeDmId.value);
    if (r.ok) dmMsgs.value = r.messages;
  } catch {
    /* 轮询临时失败忽略 */
  }
}
function startDmPolling() {
  stopDmPolling();
  dmPollTimer = setInterval(() => void refreshDmMessages(), 2000);
}
function stopDmPolling() {
  if (dmPollTimer) {
    clearInterval(dmPollTimer);
    dmPollTimer = null;
  }
}

async function sendDmMessage() {
  const raw = dmInput.value.trim();
  if (!raw || !activeDmId.value) return;
  dmInput.value = "";
  try {
    const r = await postDmMessage(activeDmId.value, {
      senderType: "user",
      senderId: currentUser.value?.id ?? "",
      content: raw,
    });
    if (r.ok) {
      dmMsgs.value = [...dmMsgs.value, r.message];
      // Agent 回复由 flock-runtime 异步落库；启动轮询刷新。
      startDmPolling();
    }
  } catch (e) {
    dmsError.value = `发送消息失败：${String(e)}`;
    dmInput.value = raw;
  }
}

async function removeActiveDm() {
  const dm = activeDm.value;
  if (!dm) return;
  if (!confirm("删除这条私信对话？")) return;
  try {
    await deleteDm(dm.id);
    activeDmId.value = null;
    dmMsgs.value = [];
    await refreshDms();
  } catch (e) {
    dmsError.value = `删除私信失败：${String(e)}`;
  }
}

/** 私信发送者显示名。 */
function dmSenderLabel(m: DmMessage): string {
  if (m.senderType === "user") return currentUser.value?.nickname || "你";
  return activeDmAgent.value?.name || m.senderId || "Agent";
}
/** 私信消息时间。 */
function dmTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// —— 多 Agent 协作平台：知识文档（knowledge_docs 第二期）——
const docs = ref<KnowledgeDoc[]>([]);
const activeDocId = ref<string | null>(null);
/** 编辑态：null=浏览；''=新建；id=编辑该文档。 */
const docEditing = ref<string | null>(null);
const docForm = reactive({ title: "", content: "" });
const docError = ref("");
const docBusy = ref(false);
const docsError = ref("");

async function refreshDocs() {
  try {
    const r = await fetchKnowledgeDocs();
    docs.value = r.ok ? r.docs : [];
    docsError.value = "";
    if (activeDocId.value && !docs.value.some((d) => d.id === activeDocId.value)) {
      activeDocId.value = null;
    }
  } catch (e) {
    docsError.value = `读取知识库失败：${String(e)}`;
  }
}

const activeDoc = computed<KnowledgeDoc | null>(() => {
  if (!activeDocId.value) return null;
  return docs.value.find((d) => d.id === activeDocId.value) ?? null;
});

function startDocCreate() {
  docEditing.value = "";
  docForm.title = "";
  docForm.content = "";
  docError.value = "";
}
function startDocEdit() {
  const d = activeDoc.value;
  if (!d) return;
  docEditing.value = d.id;
  docForm.title = d.title;
  docForm.content = d.content;
  docError.value = "";
}
function cancelDocEdit() {
  docEditing.value = null;
  docError.value = "";
}
async function saveDoc() {
  const title = docForm.title.trim();
  if (!title) {
    docError.value = "请填写文档标题";
    return;
  }
  docBusy.value = true;
  docError.value = "";
  try {
    if (docEditing.value === "") {
      const r = await createKnowledgeDoc({ title, content: docForm.content });
      if (r.ok) {
        activeDocId.value = r.doc.id;
        docEditing.value = null;
        await refreshDocs();
      }
    } else if (docEditing.value) {
      const r = await updateKnowledgeDoc(docEditing.value, { title, content: docForm.content });
      if (r.ok) {
        activeDocId.value = r.doc.id;
        docEditing.value = null;
        await refreshDocs();
      }
    }
  } catch (e) {
    docError.value = `保存失败：${String(e)}`;
  } finally {
    docBusy.value = false;
  }
}
async function removeActiveDoc() {
  const d = activeDoc.value;
  if (!d) return;
  if (!confirm(`删除文档「${d.title}」？该操作不可撤销。`)) return;
  docBusy.value = true;
  docError.value = "";
  try {
    await deleteKnowledgeDoc(d.id);
    activeDocId.value = null;
    await refreshDocs();
  } catch (e) {
    docError.value = `删除失败：${String(e)}`;
  } finally {
    docBusy.value = false;
  }
}
/** 知识文档时间。 */
function docTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// —— 多 Agent 协作平台：看板（boards + board_tasks 第二期）——
const boards = ref<BoardInfo[]>([]);
const activeBoardId = ref<string | null>(null);
const boardTasks = ref<BoardTask[]>([]);
const boardError = ref("");
const boardTaskInput = ref("");
/** 新建任务时选中的指派对象：""=未指派；"user:xxx"/"agent:xxx"。 */
const boardAssignKey = ref("");
/** 当前看板加载的完整 board 对象。 */
const activeBoard = computed<BoardInfo | null>(() => {
  if (!activeBoardId.value) return null;
  return boards.value.find((b) => b.id === activeBoardId.value) ?? null;
});
/** 按 status 分组。 */
const boardTasksByStatus = computed(() => {
  const map: Record<string, BoardTask[]> = { todo: [], doing: [], done: [] };
  for (const t of boardTasks.value) {
    const s = t.status === "doing" || t.status === "done" ? t.status : "todo";
    map[s].push(t);
  }
  return map;
});

async function refreshBoards() {
  try {
    const r = await fetchBoards();
    boards.value = r.ok ? r.boards : [];
    boardError.value = "";
    if (activeBoardId.value && !boards.value.some((b) => b.id === activeBoardId.value)) {
      activeBoardId.value = null;
      boardTasks.value = [];
    }
  } catch (e) {
    boardError.value = `读取看板列表失败：${String(e)}`;
  }
}

async function openBoard(id: string) {
  activeBoardId.value = id;
  boardTasks.value = [];
  boardError.value = "";
  try {
    const r = await fetchBoardTasks(id);
    if (r.ok) boardTasks.value = r.tasks;
  } catch (e) {
    boardError.value = `打开看板失败：${String(e)}`;
  }
}

function startBoardCreate() {
  const name = prompt("新看板名称：");
  if (!name || !name.trim()) return;
  void (async () => {
    try {
      const r = await createBoard({ name: name.trim() });
      if (r.ok) {
        await refreshBoards();
        void openBoard(r.board.id);
      }
    } catch (e) {
      boardError.value = `创建看板失败：${String(e)}`;
    }
  })();
}

async function removeActiveBoard() {
  const b = activeBoard.value;
  if (!b) return;
  if (!confirm(`删除看板「${b.name}」？所有任务也会被删除。`)) return;
  try {
    await deleteBoard(b.id);
    activeBoardId.value = null;
    boardTasks.value = [];
    await refreshBoards();
  } catch (e) {
    boardError.value = `删除看板失败：${String(e)}`;
  }
}

async function addBoardTask() {
  const raw = boardTaskInput.value.trim();
  if (!raw || !activeBoardId.value) return;
  boardTaskInput.value = "";
  const assignKey = boardAssignKey.value;
  boardAssignKey.value = "";
  const [assignType, assignId] = assignKey ? assignKey.split(":") : [];
  try {
    const r = await createBoardTask({
      boardId: activeBoardId.value,
      title: raw,
      assigneeType: assignType || undefined,
      assigneeId: assignId || undefined,
    });
    if (r.ok) boardTasks.value = [...boardTasks.value, r.task];
  } catch (e) {
    boardError.value = `添加任务失败：${String(e)}`;
  }
}

async function moveTask(task: BoardTask, newStatus: "todo" | "doing" | "done") {
  try {
    const r = await updateBoardTask(task.id, { status: newStatus });
    if (r.ok) {
      boardTasks.value = boardTasks.value.map((t) => (t.id === task.id ? r.task : t));
    }
  } catch (e) {
    boardError.value = `移动任务失败：${String(e)}`;
  }
}

async function removeBoardTask(task: BoardTask) {
  if (!confirm(`删除任务「${task.title}」？`)) return;
  try {
    await deleteBoardTask(task.id);
    boardTasks.value = boardTasks.value.filter((t) => t.id !== task.id);
  } catch (e) {
    boardError.value = `删除任务失败：${String(e)}`;
  }
}

/** 任务指派者显示名。 */
function taskAssigneeLabel(task: BoardTask): string {
  if (!task.assigneeId) return "";
  if (task.assigneeType === "agent") {
    const a = agents.value.find((x) => x.id === task.assigneeId);
    return a?.name || task.assigneeId.slice(0, 8);
  }
  if (task.assigneeId === "me") return currentUser.value?.nickname || "你";
  return task.assigneeId.slice(0, 8);
}

/** 卡片上快速改指派：type/id 传空则清除指派。 */
async function assignTask(task: BoardTask, type: string, id: string) {
  try {
    const r = await updateBoardTask(task.id, { assigneeType: type, assigneeId: id });
    if (r.ok) {
      boardTasks.value = boardTasks.value.map((t) => (t.id === task.id ? r.task : t));
    }
  } catch (e) {
    boardError.value = `指派失败：${String(e)}`;
  }
}

/** 卡片指派 select 的 change 处理。 */
function onTaskAssignChange(e: Event, task: BoardTask) {
  const val = (e.target as HTMLSelectElement).value;
  if (!val) {
    void assignTask(task, "", "");
    return;
  }
  const [type, id] = val.split(":");
  void assignTask(task, type, id || "");
}

// —— 多 Agent 协作平台：频道（一级容器，可含多个 Agent 成员，@定向/广播派发）——
const channels = ref<ChannelInfo[]>([]);
const activeChannelId = ref<string | null>(null);
/** 当前频道详情（含成员）。 */
const channelDetail = ref<{ channel: ChannelInfo; members: ChannelMember[] } | null>(null);
/** 当前频道消息。 */
const channelMsgs = ref<ChannelMessage[]>([]);
const channelsError = ref("");
/** 频道消息输入框。 */
const channelInput = ref("");
/** 频道 @ 补全菜单状态。 */
const chAtOpen = ref(false);
const chAtQuery = ref("");
/** 补全候选：当前频道内的 Agent 成员（去重），返回 AgentInfo 列表。 */
const chAtFiltered = computed<AgentInfo[]>(() => {
  const memberAgents = activeChannelAgents.value
    .map((m) => agents.value.find((x) => x.id === m.memberId))
    .filter((x): x is AgentInfo => !!x);
  if (!chAtQuery.value) return memberAgents;
  const q = chAtQuery.value.toLowerCase();
  return memberAgents.filter((a) => a.name.toLowerCase().includes(q));
});
/** 频道输入 @ 补全：输入 @ 后弹出当前频道内的 Agent 成员列表。 */
function onChannelInput() {
  const t = channelInput.value;
  const atIdx = t.lastIndexOf("@");
  if (atIdx >= 0) {
    chAtQuery.value = t.slice(atIdx + 1);
    chAtOpen.value = true;
  } else {
    chAtOpen.value = false;
  }
}
function pickChannelAt(a: AgentInfo) {
  if (!a?.name) return;
  // 替换最后一个 @ 前缀为 @AgentName
  const atIdx = channelInput.value.lastIndexOf("@");
  if (atIdx >= 0) {
    channelInput.value = channelInput.value.slice(0, atIdx) + "@" + a.name + " ";
  }
  chAtOpen.value = false;
}
/** 当前频道内的 Agent 成员（详情对象的成员里 memberType=agent）。 */
const activeChannelAgents = computed<ChannelMember[]>(() =>
  (channelDetail.value?.members ?? []).filter((m) => m.memberType === "agent"),
);
/** 频道成员管理面板是否展开。 */
const channelMemberOpen = ref(false);
/** 频道内消息轮询定时器（Agent 异步回复后刷新可见）。 */
let channelPollTimer: ReturnType<typeof setInterval> | null = null;
const activeChannel = computed<ChannelInfo | null>(() => {
  if (!activeChannelId.value) return null;
  return channels.value.find((c) => c.id === activeChannelId.value) ?? null;
});

async function refreshChannels() {
  try {
    const r = await fetchChannels();
    channels.value = r.ok ? r.channels : [];
    channelsError.value = "";
    if (activeChannelId.value && !channels.value.some((c) => c.id === activeChannelId.value)) {
      activeChannelId.value = null;
      channelDetail.value = null;
      channelMsgs.value = [];
    }
  } catch (e) {
    channelsError.value = `读取频道列表失败：${String(e)}`;
  }
}

async function openChannel(id: string) {
  activeChannelId.value = id;
  channelDetail.value = null;
  channelMsgs.value = [];
  try {
    const [d, m] = await Promise.all([fetchChannelDetail(id), fetchChannelMessages(id)]);
    if (d.ok) channelDetail.value = { channel: d.channel, members: d.members };
    if (m.ok) channelMsgs.value = m.messages;
  } catch (e) {
    channelsError.value = `打开频道失败：${String(e)}`;
  }
}

function startChannelCreate() {
  const name = prompt("新频道名称：");
  if (!name || !name.trim()) return;
  void (async () => {
    try {
      const r = await createChannel({ name: name.trim() });
      if (r.ok) {
        await refreshChannels();
        void openChannel(r.channel.id);
      }
    } catch (e) {
      channelsError.value = `创建频道失败：${String(e)}`;
    }
  })();
}

async function removeActiveChannel() {
  const c = activeChannel.value;
  if (!c) return;
  if (!confirm(`删除频道「${c.name}」？该操作不可撤销。`)) return;
  try {
    await deleteChannel(c.id);
    activeChannelId.value = null;
    channelDetail.value = null;
    channelMsgs.value = [];
    await refreshChannels();
  } catch (e) {
    channelsError.value = `删除频道失败：${String(e)}`;
  }
}

/** 当前用户在频道的昵称（本地单用户，缺省“你”）。 */
function channelSenderName(): string {
  return currentUser.value?.nickname || "你";
}

async function sendChannelMessage() {
  const raw = channelInput.value.trim();
  if (!raw || !activeChannelId.value) return;
  channelInput.value = "";
  try {
    const r = await postChannelMessage(activeChannelId.value, {
      senderType: "user",
      senderId: currentUser.value?.id ?? "",
      content: raw,
    });
    if (r.ok) {
      channelMsgs.value = [...channelMsgs.value, r.message];
      // Agent 回复由 flock-runtime 异步落库；启动轮询刷新。
      startChannelPolling();
    }
  } catch (e) {
    channelsError.value = `发送消息失败：${String(e)}`;
    channelInput.value = raw;
  }
}

async function refreshChannelMessages() {
  if (!activeChannelId.value) return;
  try {
    const r = await fetchChannelMessages(activeChannelId.value);
    if (r.ok) channelMsgs.value = r.messages;
  } catch {
    /* 轮询临时失败忽略 */
  }
}
function startChannelPolling() {
  stopChannelPolling();
  channelPollTimer = setInterval(() => void refreshChannelMessages(), 2000);
}
function stopChannelPolling() {
  if (channelPollTimer) {
    clearInterval(channelPollTimer);
    channelPollTimer = null;
  }
}

/** 把某 Agent 加入当前频道成员。 */
async function addAgentToChannel(agent: AgentInfo) {
  if (!activeChannelId.value) return;
  try {
    await addChannelMember(activeChannelId.value, { memberType: "agent", memberId: agent.id });
    const d = await fetchChannelDetail(activeChannelId.value);
    if (d.ok) channelDetail.value = { channel: d.channel, members: d.members };
  } catch (e) {
    channelsError.value = `添加成员失败：${String(e)}`;
  }
}

/** 从当前频道移除某 Agent 成员。 */
async function removeAgentFromChannel(member: ChannelMember) {
  if (!activeChannelId.value) return;
  try {
    await removeChannelMember(activeChannelId.value, { memberType: "agent", memberId: member.memberId });
    const d = await fetchChannelDetail(activeChannelId.value);
    if (d.ok) channelDetail.value = { channel: d.channel, members: d.members };
  } catch (e) {
    channelsError.value = `移除成员失败：${String(e)}`;
  }
}

/** 频道消息发送者显示名：Agent 成员 → 名称；用户 → 昵称。 */
function channelSenderLabel(m: ChannelMessage): string {
  if (m.senderType === "user") return channelSenderName();
  const agent = agents.value.find((a) => a.id === m.senderId);
  return agent?.name || m.senderId || "Agent";
}

/** 频道消息时间。 */
function channelTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** 离开“对话”页时记住当前打开的会话，切回时恢复上次的会话视图。 */
const lastInboxConvId = ref<string | null>(null);
/** 会话列表搜索关键字（搜索框）。 */
const searchQuery = ref("");
/** hover 到哪个会话（用于显示“…”按钮）。 */
const hoverConvId = ref<string | null>(null);
/** 哪个会话的“…”菜单展开中。 */
const menuConvId = ref<string | null>(null);
/** 正在重命名的会话 id 与输入框文案（空 = 未在重命名）。 */
const renamingId = ref<string | null>(null);
const renamingText = ref("");
// —— 按会话隔离的消息与流式状态（避免 A 流式时切到 B 显示串扰 / 完成时自动切回）——
const msgsByConv = reactive<Record<string, FlockMessage[]>>({});
const streamTextByConv = reactive<Record<string, string>>({});
/** 正在流式/执行的会话 id（一次只有一个会话有任务）。 */
const activeStreamConv = ref<string | null>(null);
/** 当前是否有 Agent 在执行（任意会话）。 */
const anyStreaming = computed(() => activeStreamConv.value !== null);
/** 当前活动会话是否正在执行（据此把发送按钮切成“停止”）。 */
const streamingCurrent = computed(() => activeStreamConv.value !== null && activeStreamConv.value === activeConvId.value);
// —— Agent 待办清单（todo/write 整表快照）——
const todoList = ref<{ content: string; status: string }[]>([]);
/** todo 卡片是否展开（默认折叠，底部显示一行摘要 + 计数）。 */
const todoExpanded = ref(false);
/** 各类状态任务计数，供折叠标题展示：如「任务 1完成 1进行 3等待」。
 *   todo 状态取 event 里的 status（pending/in_progress/completed）。 */
const todoCounts = computed(() => {
  const c = { done: 0, run: 0, wait: 0, other: 0 };
  for (const t of todoList.value) {
    if (t.status === "completed") c.done++;
    else if (t.status === "in_progress") c.run++;
    else if (t.status === "pending") c.wait++;
    else c.other++;
  }
  return c;
});
// Agent 回复时在头像/名下方显示的“正在思考中…”状态；仅流式回复那一条展示。
// —— Agent 活动步骤（过程步骤条）：把 DSH 的过程事件（工具/命令/压缩/重试）渲染为一条条小结 ——
//    每条 chip 形如 { id, icon, label, status: 'running'|'done'|'fail'|'info', note? }。
interface ProcChip {
  id: string;
  icon: string;
  label: string;
  status: 'running' | 'done' | 'fail' | 'info';
  note?: string;
}
const procSteps = ref<ProcChip[]>([]);
// —— 子 Agent（subagent）：父会话派生的子任务列表，供“子任务”区块展示 ——
const subagents = ref<SubagentInfo[]>([]);
async function refreshSubagents() {
  if (!activeConvId.value) return;
  try {
    const r = await fetchSubagents(activeConvId.value);
    subagents.value = r.ok ? r.subagents : [];
  } catch {
    /* 拉取子任务失败不影响主流程，保持现状 */
  }
}
// 某条 assistant 消息应内联显示的子任务：来自去重后的 inlineSubagentsByMsgId。
// 一个 turn 只在第一条 assistant 消息处显示一次子任务，避免在后续同 turn 消息旁重复。
function msgInlineSubagents(m: FlockMessage): SubagentInfo[] {
  return inlineSubagentsByMsgId.value.get(m.id) ?? []
}
// 无可靠归属的子任务：无 turn，或其 turn 未在当前消息流里出现为内联（应显示在末尾聚合）。
// 排除已内联到某条消息的，避免与内联重复。
function orphanSubagents(): SubagentInfo[] {
  const inlinedIds = new Set<string>()
  for (const arr of inlineSubagentsByMsgId.value.values()) for (const s of arr) inlinedIds.add(s.id)
  return subagents.value.filter((s) => !inlinedIds.has(s.id))
}
// 展开的子任务轨迹：expandedSubagentId → 该子任务的轨迹块（null = 未展开/加载中）。
const expandedSubagentId = ref<string | null>(null);
const subagentTrajectories = ref<Record<string, SubagentTrajectory[]>>({});
const subagentTrajectoryLoading = ref<Record<string, boolean>>({});
/** 点击某子任务：展开/收起其轨迹（思考/工具调用/文本）。首次展开时拉取并缓存。 */
async function toggleSubagentTrajectory(s: SubagentInfo) {
  if (expandedSubagentId.value === s.id) {
    expandedSubagentId.value = null;
    return
  }
  expandedSubagentId.value = s.id
  if (!subagentTrajectories.value[s.id] && !subagentTrajectoryLoading.value[s.id]) {
    subagentTrajectoryLoading.value[s.id] = true
    try {
      const r = await fetchSubagentTrajectory(activeConvId.value ?? "", s.id)
      subagentTrajectories.value[s.id] = r.ok ? r.trajectory : []
    } catch {
      subagentTrajectories.value[s.id] = []
    } finally {
      subagentTrajectoryLoading.value[s.id] = false
    }
  }
}
function labelOfTool(name?: string) {
  const n = (name || '').split(/[\\/]/).filter(Boolean).pop() || name || '工具';
  return n.replace(/[_-]+/g, ' ').trim();
}
function applyProc(p: { type: string; todos?: { content: string; status: string }[]; [k: string]: unknown }) {
  if (p.type === "todo/write" && Array.isArray(p.todos)) {
    todoList.value = p.todos.slice(0, 40);
    todoExpanded.value = false; // 每轮新 todo 快照默认折叠展示
    return;
  }
  const put = (chip: ProcChip) => {
    const i = procSteps.value.findIndex((x) => x.id === chip.id);
    if (i >= 0) procSteps.value[i] = chip;
    else procSteps.value.push(chip);
  };
  if (p.type === "tool/call") {
    put({ id: `tool:${p.callId}`, icon: '⚙', label: labelOfTool(p.name as string), status: 'running' });
  } else if (p.type === "tool/result") {
    // tool/result 不带 name，复用同 callId 的 running chip 的 label，避免完成态丢失工具名。
    const prev = procSteps.value.find((x) => x.id === `tool:${p.callId}`);
    put({ id: `tool:${p.callId}`, icon: '⚙', label: prev?.label ?? labelOfTool(p.name as string), status: p.ok === false ? 'fail' : 'done' });
  } else if (p.type === "command/run") {
    put({ id: `cmd:${p.commandId}`, icon: '⌘', label: `/${(p.name as string) || ''}`, status: 'running' });
  } else if (p.type === "command/done") {
    put({ id: `cmd:${p.commandId}`, icon: '⌘', label: `/${(p.name as string) || ''}`, status: p.ok === false ? 'fail' : 'done' });
  } else if (p.type === "compaction/start") {
    put({ id: `cmp:${p.compactionId}`, icon: '⟳', label: '正在压缩上下文…', status: 'running' });
  } else if (p.type === "compaction/end") {
    put({ id: `cmp:${p.compactionId}`, icon: '⟳', label: '上下文已压缩', status: p.error ? 'fail' : 'done' });
  } else if (p.type === "llm/retry") {
    // 重试可能连发多次：用固定 id，仅更新“第 N 次”计数与退避，避免步骤条堆积多条重试 chip。
    put({ id: 'retry', icon: '↻', label: `重试中（第 ${p.retry ?? 1} 次）`, status: 'info', note: typeof p.delayMs === 'number' && p.delayMs > 0 ? `${Math.round(p.delayMs / 1000)}s 后重试` : undefined });
  }
}

// —— 权限审批：轮询后端未决审批并弹卡，用户决策回传 ——
const pendingApprovals = ref<PendingApproval[]>([]);
let approvalPollTimer: ReturnType<typeof setInterval> | null = null;
async function pollApprovals() {
  try {
    const r = await fetchPendingApprovals();
    if (r.ok) pendingApprovals.value = r.approvals;
  } catch {
    /* 忽略轮询临时失败 */
  }
}
function startApprovalPolling() {
  stopApprovalPolling();
  void pollApprovals();
  approvalPollTimer = setInterval(() => void pollApprovals(), 1500);
}
function stopApprovalPolling() {
  if (approvalPollTimer) {
    clearInterval(approvalPollTimer);
    approvalPollTimer = null;
  }
}
/** 属于“当前活动会话”的未决审批（审批按会话隔离，避免 A 的审批串到 B）。 */
const currentApprovals = computed(() =>
  pendingApprovals.value.filter(a => !activeConvId.value || a.conversationId === activeConvId.value),
);
// 审批覆盖层：当前会话有待决审批即显示（切回会话立即出现，不再延迟）。
const approvalVisible = computed(() => currentApprovals.value.length > 0);

// —— 用户决策窗口（Agent 用 ask_user_question 询问用户选择方案/回答问题） ——
const pendingQuestions = ref<PendingQuestion[]>([]);
// 决策窗口：当前会话有未决决策即显示（切回会话立即出现，不再延迟）。
const questionVisible = computed(() => !!currentQuestionSession.value);
let questionPollTimer: ReturnType<typeof setInterval> | null = null;
const questionIdx = ref(0); // 当前展示第几个问题（多问题时切换）
// 每题已选/自定义回答（按 question id 记录）
const answersMap = ref<Record<string, { selected: string[]; custom: string }>>({});

/** 当前活动会话是否有等待决策的问题（用于会话列表“等待决策”状态）。 */
function pendingQuestionOf(cid: string | null | undefined): PendingQuestion | undefined {
  return pendingQuestions.value.find(q => !cid || q.conversationId === cid);
}
const currentQuestionSession = computed(() => {
  const p = pendingQuestions.value.find(q => !activeConvId.value || q.conversationId === activeConvId.value);
  return p ?? null;
});
const currentQuestion = computed<UserQuestion | null>(() => {
  const p = currentQuestionSession.value;
  if (!p) return null;
  return p.questions[questionIdx.value] ?? null;
});

function pollQuestions() {
  try {
    fetchPendingQuestions().then((r) => { if (r.ok) pendingQuestions.value = r.questions; }).catch(() => {});
  } catch { /* 忽略轮询临时失败 */ }
}
function startQuestionPolling() {
  stopQuestionPolling();
  void pollQuestions();
  questionPollTimer = setInterval(() => void pollQuestions(), 1500);
}
function stopQuestionPolling() {
  if (questionPollTimer) { clearInterval(questionPollTimer); questionPollTimer = null; }
}

// 轮询到“当前会话”的决策问题时，仅在新决策出现时重置题目索引并预置答案容器。
// 用决策 id 区分：轮询刷新同一决策不会重置（解决多决策点“下一个”自动跳回问题 6）。
let shownQuestionId: string | null = null;
watch(currentQuestionSession, (p) => {
  const pid = p?.id ?? null;
  if (!p) {
    shownQuestionId = null;
    return;
  }
  if (pid !== shownQuestionId) {
    shownQuestionId = pid;
    questionIdx.value = 0; // 仅新决策（或切到另一个会话/另一组决策）重置
    for (const q of p.questions ?? []) {
      if (!answersMap.value[q.id]) answersMap.value[q.id] = { selected: [], custom: "" };
    }
  }
});

function questionAnswer(): { selected: string[]; custom: string } {
  const q = currentQuestion.value;
  if (!q) return { selected: [], custom: "" };
  return answersMap.value[q.id] ??= { selected: [], custom: "" };
}
function toggleQuestionOpt(label: string) {
  const q = currentQuestion.value;
  if (!q) return;
  const a = answersMap.value[q.id] ??= { selected: [], custom: "" };
  if (q.multiSelect) {
    a.selected = a.selected.includes(label) ? a.selected.filter(l => l !== label) : [...a.selected, label];
  } else {
    a.selected = [label];
    a.custom = ""; // 选了预设选项则清空自定义
  }
}
function setQuestionCustom(v: string) {
  const q = currentQuestion.value;
  if (!q) return;
  const a = answersMap.value[q.id] ??= { selected: [], custom: "" };
  a.custom = v;
  if (v.trim()) a.selected = []; // 输入自定义则清空预设选择
}
function canSubmitQuestions(): boolean {
  const p = currentQuestionSession.value;
  if (!p) return false;
  // 每个问题至少有一个选择或自定义回答才可提交
  return (p.questions ?? []).every((q) => {
    const a = answersMap.value[q.id];
    return !!a && (a.selected.length > 0 || !!a.custom.trim());
  });
}
async function submitQuestions() {
  const p = currentQuestionSession.value;
  if (!p || !canSubmitQuestions()) return;
  const answers = (p.questions ?? []).map((q) => {
    const a = answersMap.value[q.id];
    return { id: q.id, selected: a?.selected ?? [], ...(a?.custom?.trim() ? { custom: a.custom } : {}) };
  });
  try {
    await submitQuestionAnswers(p.id, answers);
  } catch (e) {
    console.error("submit question answers failed:", e);
  } finally {
    pendingQuestions.value = pendingQuestions.value.filter((x) => x.id !== p.id);
    shownQuestionId = null;
    questionIdx.value = 0;
  }
}
async function handleApprovalDecision(d: PendingApproval, decision: "allow-once" | "reject") {
  try {
    await decideApproval(d.id, decision);
  } finally {
    pendingApprovals.value = pendingApprovals.value.filter((x) => x.id !== d.id);
  }
}


// B2：模型 / 推理 / 权限（空态所选 = 将创建会话的配置）
const cfg = ref<FlockConfig | null>(null);
const catalog = ref<ModelCatalog | null>(null);
/** 按提供方分组的模型目录（供模型下拉分类显示）。 */
const modelGroups = computed(() => {
  const models = catalog.value?.models ?? [];
  const map = new Map<string, { provider: string; models: typeof models }>();
  for (const m of models) {
    if (!map.has(m.provider)) map.set(m.provider, { provider: m.provider, models: [] });
    map.get(m.provider)!.models.push(m);
  }
  return [...map.values()];
});
/** 提供方显示名。 */
const providerLabel = (p: string) => (p === "deepseek-official" ? "DeepSeek（官方）" : p);
const homeModel = ref<ModelSelection>({ provider: "deepseek-official", model: "deepseek-v4-flash", reasoningEffort: "" });
const presetsList = ref<AgentPresetInfo[]>([]);
const homePreset = ref("");
const workspacesList = ref<AgentWorkspaceInfo[]>([]);
const homeWorkspace = ref("");
const homePermission = ref("workspace-write");
const presets: Record<string, string> = {
  "workspace-write": "默认权限",
  "read-only": "允许只读",
  "danger-full-access": "完全允许",
};
const rLabel: Record<string, string> = {
  off: "Off",
  low: "Low",
  high: "High",
  max: "Max",
};

// B2-会话态：当前打开会话的模型/推理/权限（底部栏展示与切换）
const convModel = ref<ModelSelection | null>(null);
const convPermission = ref<string | null>(null);

async function loadConvMeta(conversationId: string) {
  try {
    const m = await fetchSessionModel(conversationId);
    if (m.ok) convModel.value = { ...m.model, reasoningEffort: m.model.reasoningEffort ?? "" };
  } catch (e) {
    console.error("load session model failed:", e);
  }
  try {
    const p = await fetchSessionPermission(conversationId);
    if (p.ok) convPermission.value = p.permission;
  } catch (e) {
    console.error("load session permission failed:", e);
  }
}

async function setConvModel(sel: ModelSelection) {
  if (!activeConvId.value) return;
  convModel.value = { ...sel };
  try {
    await selectSessionModel(activeConvId.value, sel);
  } catch (e) {
    console.error("select model failed:", e);
  }
}

/** 解析复合模型值 "provider::modelId"。 */
function splitModelKey(k: string): { provider: string; model: string } {
  const i = k.indexOf("::");
  return i >= 0
    ? { provider: k.slice(0, i), model: k.slice(i + 2) }
    : { provider: "deepseek-official", model: k };
}
/** 新建会话模型下拉选择：同步 provider 与 model。 */
function onHomeModelChange(v: string) {
  const { provider, model } = splitModelKey(v);
  homeModel.value = { ...homeModel.value, provider, model };
}
/** 当前会话模型下拉选择：同步 provider 与 model。 */
function onConvModelChange(v: string) {
  const { provider, model } = splitModelKey(v);
  setConvModel({ provider, model, reasoningEffort: convModel.value?.reasoningEffort });
}

async function setConvPermission(preset: string) {
  if (!activeConvId.value) return;
  convPermission.value = preset;
  try {
    await setSessionPermission(activeConvId.value, preset);
  } catch (e) {
    console.error("set permission failed:", e);
  }
}

// @：前端 / 命令触发菜单（基于 /flock/v1/session/:id/commands）
const commandOpen = ref(false);
const commandItems = ref<FlockCommand[]>([]);
const commandFiltered = ref<FlockCommand[]>([]);
const skillItems = ref<SkillInfo[]>([]);
const skillFiltered = ref<SkillInfo[]>([]);

/** 确保已有一个会话可依附（空态首次输入 @/ 时创建默认会话，对齐官方空态=真会话）。 */
async function ensureConversationReady() {
  if (activeConvId.value) return activeConvId.value;
  const r = await createConversation({
    kind: "inbox",
    title: "新会话",
    presetId: homePreset.value || undefined,
    workspace: homeWorkspace.value || undefined,
  });
  const conv = r.conversation;
  conversations.value.unshift(conv);
  activeConvId.value = conv.id;
  return conv.id;
}

/** 确保命令/技能清单已加载（缓存）。返回 { items, skills }，供菜单与自动提交共用。 */
async function ensureCommandCatalog(): Promise<{ items: FlockCommand[]; skills: SkillInfo[] }> {
  let items: FlockCommand[] = commandItems.value;
  if (!items.length) {
    try {
      const r = await fetchCommands(activeConvId.value ?? "");
      items = r.commands;
      commandItems.value = items;
    } catch (e) {
      console.error("fetch commands failed:", e);
      items = [];
    }
  }
  let skills: SkillInfo[] = skillItems.value;
  if (!skills.length) {
    try {
      const r = await fetchSkills();
      skills = r.skills ?? [];
      skillItems.value = skills;
    } catch (e) {
      console.error("fetch skills failed:", e);
      skills = [];
    }
  }
  return { items, skills };
}

async function openCommandMenu(filter: string) {
  await ensureConversationReady();
  if (!activeConvId.value) return;
  const { items, skills } = await ensureCommandCatalog();
  const kw = filter.slice(1).toLowerCase().trim();
  commandFiltered.value = items.filter((c) => !kw || c.name.toLowerCase().includes(kw));
  skillFiltered.value = skills.filter((c) => !kw || c.name.toLowerCase().includes(kw));
  commandOpen.value = commandFiltered.value.length > 0 || skillFiltered.value.length > 0;
}

function pickSkill(sk: SkillInfo) {
  const name = sk.name || sk.id;
  setActiveInput(`/${name} `);
  refChips.value.push({ kind: "skill", label: `/${name}` });
  commandOpen.value = false;
  atOpen.value = false;
  rebuildComposerHtml();
  rebuildHomeHtml();
}

function pickCommand(cmd: FlockCommand) {
  setActiveInput(`/${cmd.name} `);
  refChips.value.push({ kind: "command", label: `/${cmd.name}` });
  commandOpen.value = false;
  atOpen.value = false;
  rebuildComposerHtml();
  rebuildHomeHtml();
}

// @：光标/输入以 @ 开头 → 列出会话 + 当前工作目录下的文件/文件夹，选中插入
type AtCandidate =
  | { kind: "session"; label: string; sub: string; fullPath?: string; sessionId?: string }
  | { kind: "file" | "folder"; label: string; sub: string; fullPath?: string; sessionId?: string };
const atOpen = ref(false);
const atItems = ref<AtCandidate[]>([]);
const atFiltered = ref<AtCandidate[]>([]);

/** 当前工作目录：会话的 workspace，否则空态所选 homeWorkspace。 */
function currentWorkspaceDir(): string {
  const conv = conversations.value.find((c) => c.id === activeConvId.value);
  return conv?.workspace || homeWorkspace.value || "";
}

async function openAtMenu(filter: string) {
  await ensureConversationReady();
  // 会话候选：取已有 DSH session 的会话（@ 引用依赖后端按 DSH session id 读快照；
  // 尚无 dshSessionId 的空会话无法被引用，不列入）。排除当前会话自身（不可 self-reference）。
  const cands: AtCandidate[] = conversations.value
    .filter((c) => c.dshSessionId && c.id !== activeConvId.value)
    .map((c) => ({
      kind: "session" as const,
      label: c.title || "会话",
      sub: c.id.slice(0, 8),
      sessionId: c.dshSessionId as string,
    }));
  // 若已有工作目录，并列其中文件/文件夹
  const dir = currentWorkspaceDir();
  if (dir) {
    try {
      const r = await fetchDir(dir);
      if (r.ok && r.items.length) {
        for (const f of r.items) {
          cands.push({ kind: f.kind, label: f.name, sub: f.kind, fullPath: f.path });
        }
      }
    } catch {
      /* 目录不可读时忽略文件候选 */
    }
  }
  atItems.value = cands;
  const kw = filter.slice(1).toLowerCase().trim();
  atFiltered.value = atItems.value.filter(
    (c) => !kw || c.label.toLowerCase().includes(kw) || c.sub.toLowerCase().includes(kw),
  );
  atOpen.value = atFiltered.value.length > 0;
}

function pickAt(c: AtCandidate) {
  setActiveInput(`@${c.label} `);
  // 记录文件/文件夹的完整路径（发送时让 Agent 直接定位）；会话记录 DSH session id
  // （发送时替换为官方 canonical mention，后端 session-reference 服务据此注入被引用会话快照）。
  refChips.value.push({
    kind: c.kind,
    label: `@${c.label}`,
    fullPath: c.fullPath,
    sessionId: c.sessionId,
  });
  atOpen.value = false;
  commandOpen.value = false;
  rebuildComposerHtml();
  rebuildHomeHtml();
}

/** base64url（无 padding）编码，浏览器端为 UTF-8 安全（UTF-8 编码后再 base64）。 */
function base64UrlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * 把当前 refChips 里的 @会话 引用替换为官方 canonical mention：
 * `@[label](dsh-session:<base64url(json(id))>)`，供后端 session-reference 服务解析注入快照。
 * 未选会话引用（文件/命令/技能）保持不变。
 */
function appendSessionMentions(text: string): string {
  let out = text;
  for (const r of refChips.value) {
    if (r.kind !== "session" || !r.sessionId) continue;
    const mention = `@[${r.label.slice(1)}](dsh-session:${base64UrlEncode(JSON.stringify(r.sessionId))})`;
    out = out.replace(r.label, mention);
  }
  return out;
}

/** 已选引用（@文件/会话、/命令/技能）：在输入框内联渲染为蓝色 token。 */
const refChips = ref<{ kind: string; label: string; fullPath?: string; sessionId?: string }[]>([]);
/** @ 候选分组：文件/文件夹 在上，会话 在下。 */
const atFileFiltered = computed(() => atFiltered.value.filter((c) => c.kind !== "session"));
const atSessionFiltered = computed(() => atFiltered.value.filter((c) => c.kind === "session"));

// —— 输入框内联高亮（contenteditable）：已选引用（@/）在输入框内渲染为蓝色 token，
//    不再显示输入框上/下方的浮层 chips 条。
function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
/** 把纯文本里属于已选引用（refChips）的片段以及附件标记包成对应 token，其余原样。 */
function renderRefs(plain: string): string {
  // contenteditable 会把纯文本行内的普通空格折叠/隐藏，选中后空格不可见，直到再次聚焦才补显。
  // 将普通空格转成 &nbsp;（显示为可见空格），纯文本仍为普通空格不影响发送。
  let html = escapeHtml(plain).replace(/ /g, "&nbsp;");
  for (const r of refChips.value) {
    const esc = escapeHtml(r.label);
    const i = html.indexOf(esc);
    if (i >= 0) html = html.slice(0, i) + `<b class="tok">${esc}</b>` + html.slice(i + esc.length);
  }
  return html;
}
function rebuildComposerHtml() {
  const el = editorEls.composer;
  if (!el) return;
  el.innerHTML = renderRefs(composerInput.value);
  setTimeout(() => placeCaretAfterToken(el), 0);
}
function rebuildHomeHtml() {
  const el = editorEls.home;
  if (!el) return;
  el.innerHTML = renderRefs(homeInput.value);
  setTimeout(() => placeCaretAfterToken(el), 0);
}
const editorEls: Record<string, HTMLElement | null> = { composer: null, home: null };
/** 把光标定位到输入内容末尾（token 连同其后的空格之后），使“@文件 ”与其后光标立即可见。 */
function placeCaretAfterToken(el: HTMLElement) {
  const range = document.createRange();
  // 末尾若是 contenteditable=false 的元素（附件 token），光标放到该元素之后（避免落到其内部/框外）
  const last = el.lastChild;
  if (last && last.nodeType === 1 && (last as HTMLElement).isContentEditable === false) {
    range.setStartAfter(last as Node);
    range.collapse(true);
  } else {
    range.selectNodeContents(el);
    range.collapse(false); // 光标到末尾（token + 其后空格之后）
  }
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  el.focus?.();
}
/** 用户编辑后同步 refChips：当前文本里已不存在的引用（被删除/修改）移出，避免过期引用残留导致后续误标蓝。 */
function syncRefChips(which: "composer" | "home", raw: string) {
  const before = refChips.value;
  const next = refChips.value.filter((r) => raw.includes(r.label));
  if (next.length !== before.length) {
    refChips.value = next;
    if (which === "composer") rebuildComposerHtml();
    else rebuildHomeHtml();
  }
}
function onEditorInput(which: "composer" | "home", raw: string) {
  if (which === "composer") {
    composerInput.value = raw;
    inputSrc.value = "composer";
  } else {
    homeInput.value = raw;
    inputSrc.value = "home";
  }
  syncRefChips(which, raw);
  detectInput(raw);
}
/** refChips 变化（选中/删除引用）时重渲染输入框内联 token。refChips 用 push 原地修改，
 *   watch 需 deep:true 才触发（否则选中后输入框不显示内容）。 */
watch(refChips, () => {
  rebuildComposerHtml();
  rebuildHomeHtml();
}, { deep: true });

/** 当前正在检测 @/ 的输入源（空态首页 home 或底部 composer）。 */
const inputSrc = ref<"home" | "composer">("composer");

/** 把文本写入当前输入框。 */
function setActiveInput(v: string) {
  if (inputSrc.value === "home") homeInput.value = v;
  else composerInput.value = v;
}

/** 提交一个调用引用 token（/命令 或 /技能），并使输入框内联渲染为蓝色 token（等价于点击弹窗选项）。 */
function commitRefToken(r: { kind: string; label: string }) {
  // 幂等：同样的 kind+label 已存在则不重复 push（自动提交可能在多次空格后重复触发）。
  if (!refChips.value.some((x) => x.kind === r.kind && x.label === r.label)) {
    refChips.value.push(r);
  }
  commandOpen.value = false;
  atOpen.value = false;
  rebuildComposerHtml();
  rebuildHomeHtml();
}

/**
 * 当输入以「/命令名 + 空格」收尾，且 `/xxx` 精确命中某条已知命令/技能时，自动提交为调用 token。
 * 解决：用户直接输入 /plan + 空格时无法“变成指令”（需点击菜单选项）；此函数让它等价于点击选项。
 * 仅在**精确命中（大小写不敏感）**时提交，避免 /pl 这类部分匹配误提交。
 */
async function commitCommandOnSpace(t: string): Promise<boolean> {
  const token = t.trimEnd().split(/\s+/)[0] || "";
  const name = token.replace(/^\//, "").toLowerCase();
  if (!name) return false;
  // 与 openCommandMenu 一致：先确保有会话可依附（空态首页首次输入 / 时），再加载清单精确匹配。
  // 避免快输入 /plan+空格时列表还没拉到（或还没有会话）而误判未命中。
  await ensureConversationReady();
  await ensureCommandCatalog();
  const cmd = commandItems.value.find((c) => c.name.toLowerCase() === name);
  if (cmd) {
    commitRefToken({ kind: "command", label: `/${cmd.name}` });
    return true;
  }
  const sk = skillItems.value.find((s) => (s.name || s.id).toLowerCase() === name);
  if (sk) {
    commitRefToken({ kind: "skill", label: `/${sk.name || sk.id}` });
    return true;
  }
  return false;
}
function detectInput(t: string) {
  if (t.startsWith("/")) {
    atOpen.value = false;
    // 输入「/命令名 + 空格」且精确命中（异步等清单）→ 自动提交为指令 token（不再要求点击菜单选项）。
    if (/\s$/.test(t)) {
      void commitCommandOnSpace(t).then((hit) => { if (!hit) openCommandMenu(t); })
      return
    }
    void openCommandMenu(t);
  } else if (t.startsWith("@")) {
    commandOpen.value = false;
    void openAtMenu(t);
  } else {
    atOpen.value = false;
    commandOpen.value = false;
  }
}

function closeCommandMenu() {
  commandOpen.value = false;
  atOpen.value = false;
}

// ＋号：附加文件（上传真实文件到会话工作区，输入框内显示附件 chip，随消息把真实路径告知 Agent）
const fileInput = ref<HTMLInputElement | null>(null);
const attachments = ref<{ name: string; token: string; path?: string }[]>([]);

function openFilePicker() {
  fileInput.value?.click();
}

async function onPickFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const files = input.files;
  if (files && files.length) {
    for (const f of Array.from(files)) {
      // 读取文件内容(base64) → 上传落盘到会话工作区
      let path = "";
      try {
        const b64 = await fileToBase64(f);
        const r = await uploadAttachment(activeConvId.value ?? "", f.name, b64);
        if (r.ok) path = r.path;
      } catch (err) {
        console.error("upload attachment failed:", err);
      }
      // 仅记录到 attachments（附件条渲染在输入框底部，独立于文本流），不写入输入文本
      attachments.value.push({ name: f.name, token: `att-${Date.now().toString(36)}-${attachments.value.length}`, path });
    }
  }
  input.value = "";
}

function fileToBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(f);
  });
}

function removeAttachment(i: number) {
  attachments.value.splice(i, 1);
}
/** 输入框按键：Enter/发送；Backspace/Delete 由浏览器原生处理（附件已独立成底部条，不在文本流中）。 */
function onEditorKeydown(which: "composer" | "home", e: KeyboardEvent) {
  if (e.key === "Enter") {
    e.preventDefault();
    if (which === "home") startInbox();
    else sendMessage();
  }
}

// 选择项目：弹系统文件夹选择器（Rust command + tauri dialog），把选中路径设为工作空间。
async function pickProjectDir() {
  const ch = new Channel<string>();
  const picked = new Promise<string | null>((resolve) => {
    ch.onmessage = (msg) => {
      try {
        resolve(msg && msg !== "null" ? (JSON.parse(msg) as string) : null);
      } catch {
        resolve(null);
      }
    };
  });
  try {
    await invoke("pick_directory", { channel: ch });
    const dir = await picked;
    if (dir) {
      homeWorkspace.value = dir;
      if (!workspacesList.value.some((w) => w.path === dir)) {
        workspacesList.value.unshift({ id: `local-${Date.now()}`, title: dir.split(/[\\/]/).pop() || dir, path: dir });
      }
      // 把所选工作区应用到当前已打开的会话：更新会话 itself + 本地列表，让@引用与 Agent cwd 一致。
      const conv = conversations.value.find((c) => c.id === activeConvId.value);
      if (conv && conv.workspace !== dir) {
        conv.workspace = dir;
        try {
          await setConversationWorkspace(conv.id, dir);
        } catch (e) {
          console.error("apply workspace to conversation failed:", e);
        }
      }
    }
  } catch (e) {
    console.error("pick_directory failed:", e);
  }
}

const current = computed(() => {
  const v = views[mode.value];
  if (mode.value === "agents") {
    // agents 列表用后端真实 Agent 成员（覆盖静态 mock）。
    const list: ListItem[] = agents.value.map((a) => ({
      kind: "agent",
      title: a.name,
      sub: a.description || (a.abilities ?? []).join(" · ") || "Agent 成员",
      time: a.updatedAt ? new Date(a.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
      active: a.id === activeAgentId.value,
    })); 
    return { ...v, list };
  }
  if (mode.value === "dms") {
    // dms 列表用后端真实私信（覆盖静态 mock）：标题 = 对端 Agent 名，摘要 = 最后一条消息。
    const list: ListItem[] = dms.value.map((d) => {
      const agent = agents.value.find((a) => a.id === d.agentId);
      const last = dmMsgs.value.length && activeDmId.value === d.id ? dmMsgs.value[dmMsgs.value.length - 1] : undefined;
      return {
        kind: "agent",
        title: agent?.name || d.agentId.slice(0, 8),
        sub: last ? last.content.slice(0, 40) : "私信",
        time: d.updatedAt ? new Date(d.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
        active: d.id === activeDmId.value,
      };
    });
    return { ...v, list };
  }
  if (mode.value === "channels") {
    // channels 列表用后端真实频道（覆盖静态 mock）。
    const list: ListItem[] = channels.value.map((c) => ({
      kind: "channel",
      title: c.name,
      sub: c.description || "频道",
      time: c.updatedAt ? new Date(c.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
      active: c.id === activeChannelId.value,
    }));
    return { ...v, list };
  }
  if (mode.value === "knowledge") {
    // knowledge 列表用后端真实文档（覆盖静态 mock）。
    const list: ListItem[] = docs.value.map((d) => ({
      kind: "channel",
      title: d.title,
      sub: d.content ? d.content.replace(/\s+/g, " ").trim().slice(0, 40) : "文档",
      time: d.updatedAt ? new Date(d.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
      active: d.id === activeDocId.value,
    }));
    return { ...v, list };
  }
  if (mode.value === "boards") {
    // boards 列表用后端真实看板（覆盖静态 mock）。
    const list: ListItem[] = boards.value.map((b) => ({
      kind: "channel",
      title: b.name,
      sub: b.description || "看板",
      time: b.updatedAt ? new Date(b.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
      active: b.id === activeBoardId.value,
    }));
    return { ...v, list };
  }
  if (mode.value !== "inbox") return v;
  // inbox 列表用后端会话（覆盖静态 mock）
  const kw = searchQuery.value.trim().toLowerCase();
  const list: ListItem[] = conversations.value
    .filter((c) => {
      if (!kw) return true;
      const hay = `${c.title || ""} ${c.lastMessage || ""}`.toLowerCase();
      return hay.includes(kw);
    })
    .map((c) => {
    const running = activeStreamConv.value === c.id;
    const waiting = pendingApprovals.value.some(a => a.conversationId === c.id);
    const hasQuestion = !!pendingQuestionOf(c.id);
    const last = (c.lastMessage || "").replace(/\s+/g, " ").trim();
    return {
      kind: "flock",
      title: c.title || "新会话",
      // 会话列表摘要：审批/决策/运行给状态文字，否则显示最后一条消息。
      sub: c.status === "error" ? "运行失败"
        : waiting ? "等待权限审批"
        : hasQuestion ? "等待决策"
        : running ? "运行中…"
        : last ? last.slice(0, 40) : "新会话",
      // 状态提示语的颜色类别
      subClass: c.status === "error" ? "error"
        : waiting ? "approval"
        : hasQuestion ? "question"
        : running ? "run"
        : undefined,
      time: c.updatedAt ? new Date(c.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
      convId: c.id,
      // 正在执行（无论当前是否在看它）→ run 绿色动效；错误 → fail；否则无状态点。
      status: c.status === "error" ? "fail" : (running || hasQuestion || waiting) ? "run" : undefined,
      active: c.id === activeConvId.value,
    };
  });
  return { ...v, list };
});

/** 指定会话是否已置顶（模板用）。 */
function isPinned(cid: string): boolean {
  const conv = conversations.value.find((c) => c.id === cid);
  return !!conv?.pinned;
}

const titleName = computed(() => {
  if (mode.value === "inbox" && !inboxStarted.value) return "Flock";
  if (mode.value === "channels") return activeChannel.value ? `# ${activeChannel.value.name}` : "频道";
  if (mode.value === "agents") return activeAgent.value ? activeAgent.value.name : "Agents";
  if (mode.value === "dms") return activeDmAgent.value ? activeDmAgent.value.name : "消息";
  if (mode.value === "knowledge") return activeDoc.value ? activeDoc.value.title : "知识库";
  if (mode.value === "boards") return activeBoard.value ? activeBoard.value.name : "看板";
  return sessionTitle.value || current.value.name;
});

const currentMsgs = computed(() => {
  if (mode.value !== "inbox") return [] as FlockMessage[];
  const cid = activeConvId.value;
  if (!cid) return [] as FlockMessage[];
  const base = msgsByConv[cid] ?? [];
  // 仅当“当前会话”正在流式时，把累积文本追加为一条 assistant 消息。
  // 切到其它会话不会显示此流式内容（避免 A 的任务串扰到 B 视图）。
  if (activeStreamConv.value !== cid) return base;
  const text = streamTextByConv[cid] ?? "";
  if (!text) return base;
  return [
    ...base,
    {
      id: "__streaming__",
      conversationId: cid,
      role: "assistant" as const,
      content: text,
      createdAt: Date.now(),
    },
  ];
});

// 子任务内联去重：一个 turn 里可能有多个 assistant/message（DSH 一次用户提问可多次输出），
// 同一批子任务只在【该 turn 的第一条 assistant 消息】下方显示一次，避免在后续同 turn 消息旁重复。
const inlineSubagentsByMsgId = computed(() => {
  const byMsg = new Map<string, SubagentInfo[]>();
  const seenTurns = new Set<number>();
  for (const m of currentMsgs.value) {
    if (m.role !== 'assistant' || m.turn === undefined || m.turn === null) continue
    if (seenTurns.has(m.turn)) continue // 该 turn 已渲染过子任务
    const matched = subagents.value.filter((s) => s.turn === m.turn)
    if (matched.length) {
      seenTurns.add(m.turn)
      byMsg.set(m.id, matched)
    }
  }
  return byMsg
})

function switchMode(m: NavMode) {
  if (settingsOpen.value) settingsOpen.value = false;
  const prev = mode.value;
  mode.value = m;
  if (prev === "inbox" && m !== "inbox") {
    // 离开“对话”页：记住当前打开的会话，切回对话页时恢复。
    lastInboxConvId.value = activeConvId.value;
    sessionTitle.value = "";
    activeConvId.value = null;
  }
  if (m === "agents") {
    // 切到 Agents 页：刷新成员列表；有 Agent 时默认选中第一个（无选中态时）。
    void refreshAgents();
    if (!activeAgentId.value && agents.value.length) {
      activeAgentId.value = agents.value[0].id;
    }
  }
  if (m === "dms") {
    // 切到消息页：刷新私信列表；有 DM 时默认选中第一个（无选中态时）。
    void refreshDms();
    if (!activeDmId.value && dms.value.length) {
      activeDmId.value = dms.value[0].id;
      void openDm(dms.value[0].id);
    }
  }
  if (m === "channels") {
    // 切到频道页：刷新频道列表；有频道时默认选中第一个。
    void refreshChannels();
    if (!activeChannelId.value && channels.value.length) {
      activeChannelId.value = channels.value[0].id;
    }
  }
  if (m === "knowledge") {
    // 切到知识库页：刷新文档列表。
    void refreshDocs();
    if (!activeDocId.value && docs.value.length) {
      activeDocId.value = docs.value[0].id;
    }
  }
  if (m === "boards") {
    // 切到看板页：刷新看板列表。
    void refreshBoards();
    if (!activeBoardId.value && boards.value.length) {
      activeBoardId.value = boards.value[0].id;
      void openBoard(boards.value[0].id);
    }
  }
  if (m === "inbox") {
    // 回到“对话”页：恢复上次离开时的会话视图（而不是空的主区域）。
    const lastId = lastInboxConvId.value;
    const conv = lastId ? conversations.value.find((c) => c.id === lastId) : undefined;
    if (conv) {
      void openConv(conv);
    } else {
      inboxStarted.value = false;
      activeConvId.value = null;
      sessionTitle.value = "";
    }
  }
}

function listItemClass(item: ListItem): string {
  if (mode.value === "inbox" && inboxStarted.value && item.active) return "item on";
  if (item.active && mode.value !== "inbox") return "item on";
  return "item";
}

/** agents 列表点击：按标题找到 Agent 并选中（详情浏览态）。 */
function selectAgentFromList(item: ListItem) {
  const a = agents.value.find((x) => x.name === item.title);
  if (!a) return;
  activeAgentId.value = a.id;
  agentEditing.value = null;
}

/** channels 列表点击：按标题找到频道并打开。 */
function selectChannelFromList(item: ListItem) {
  const c = channels.value.find((x) => x.name === item.title);
  if (!c) return;
  void openChannel(c.id);
}

/** dms 列表点击：按标题（Agent 名）找到私信并打开。 */
function selectDmFromList(item: ListItem) {
  const dm = dms.value.find((d) => {
    const a = agents.value.find((x) => x.name === item.title);
    return a ? d.agentId === a.id : false;
  });
  if (!dm) return;
  void openDm(dm.id);
}

/** knowledge 列表点击：按标题找到文档并选中。 */
function selectDocFromList(item: ListItem) {
  const d = docs.value.find((x) => x.title === item.title);
  if (!d) return;
  activeDocId.value = d.id;
  docEditing.value = null;
}

/** boards 列表点击：按标题找到看板并打开。 */
function selectBoardFromList(item: ListItem) {
  const b = boards.value.find((x) => x.name === item.title);
  if (!b) return;
  void openBoard(b.id);
}

// —— 设置页（三栏）——
function openSettings() {
  userMenuOpen.value = false;
  settingsOpen.value = true;
  settingsSection.value = "general";
}
function selectSettingsSection(key: string) {
  settingsSection.value = key;
}
/** 打开一个配置文件路径（系统默认应用，如 `open settings.yaml`）。 */
function openSettingsFile(path: string) {
  invoke("open_path", { path }).catch((e) => {
    console.error("open_path failed:", e);
  });
}

function letter(item: ListItem): string {
  if (item.kind === "flock") return "FL";
  if (mode.value === "knowledge") return "☰";
  if (mode.value === "boards") return "▣";
  if (item.kind === "channel") return "#";
  return item.title.slice(0, 1);
}

async function refreshConversations() {
  try {
    const r = await listConversations();
    conversations.value = r.conversations;
  } catch (e) {
    console.error("list conversations failed:", e);
  }
}

/** 打开一个已有会话：切到 inbox、拉历史。 */
async function openConv(conv: Conversation) {
  mode.value = "inbox";
  inboxStarted.value = true;
  activeConvId.value = conv.id;
  sessionTitle.value = conv.title || "新会话";
  void loadConvMeta(conv.id);
  // 打开会话时刷新“子任务”区块（已有历史会话可能已派生子 Agent）。
  void refreshSubagents();
  // 从后端拉全量消息，覆盖本地缓存：修复“派生子 Agent 后多轮 assistant 消息
  // 只在实时流里显示首条，切回/重开会话又因缓存已存在而不再刷新”的问题。
  // 该会话正在流式时跳过覆盖（避免冲掉正在累积的实时增量），非流式时总是拉全量。
  if (activeStreamConv.value !== conv.id) {
    try {
      const r = await listMessages(conv.id);
      msgsByConv[conv.id] = r.messages;
    } catch (e) {
      console.error("load messages failed:", e);
    }
  } else if (!msgsByConv[conv.id]) {
    // 会话正在流式且尚无缓存：仍然给个空数组兜底，避免渲染时读到 undefined。
    msgsByConv[conv.id] = [];
  }
}

async function openExistingInbox(item: ListItem) {
  // 优先按 conversation id 精确定位（同名标题不再命中第一个）
  const conv = item.convId
    ? conversations.value.find((c) => c.id === item.convId)
    : conversations.value.find((c) => (c.title || "新会话") === item.title);
  if (conv) await openConv(conv);
}

// —— 会话列表“…”菜单：置顶 / 重命名 ——
function toggleMenu(item: ListItem) {
  menuConvId.value = menuConvId.value === item.convId ? null : (item.convId ?? null);
}
async function togglePin(item: ListItem) {
  const cid = item.convId;
  const conv = cid ? conversations.value.find((c) => c.id === cid) : undefined;
  if (!conv) return;
  const next = !conv.pinned;
  conv.pinned = next; // 本地先更新（置顶项会排到前面）
  menuConvId.value = null;
  try {
    await setConversationPinned(conv.id, next);
  } catch (e) {
    console.error("set pinned failed:", e);
  } finally {
    void refreshConversations();
  }
}
function startRename(item: ListItem) {
  const conv = item.convId ? conversations.value.find((c) => c.id === item.convId) : undefined;
  if (!conv) return;
  renamingId.value = conv.id;
  renamingText.value = conv.title || ""; // 保留原标题，不清空
  menuConvId.value = null;
  // 聚焦输入框并全选（重命名时方便直接覆盖）
  void nextTick(() => {
    const el = document.getElementById(`rename-${conv.id}`) as HTMLInputElement | null;
    el?.focus();
    el?.select();
  });
}
async function confirmRename(id: string) {
  renamingId.value = null;
  const conv = conversations.value.find((c) => c.id === id);
  const t = renamingText.value.trim();
  if (conv && t && t !== conv.title) {
    const prev = conv.title;
    conv.title = t;
    try {
      await renameConversation(id, t);
    } catch (e) {
      console.error("rename failed:", e);
      conv.title = prev;
    } finally {
      void refreshConversations();
    }
  }
}

/** 发送一条消息（真实后端 + SSE 流式）。 */
async function sendInboxText(content: string, displayContent?: string) {
  // 记录本次发送的会话 id（函数作用域，catch/finally 也能读；避免错误写入切走的会话）。
  let sendConvId: string | null = null;
  try {
    let conv = conversations.value.find((c) => c.id === activeConvId.value);
    const isNew = !conv;
    // 并发保护：仅当“要发送的这个会话”本身正在运行（Agent 仍在执行/等待审批/决策）时才拦截，
    // 其它会话不受影响（某会话有审批/决策任务时，其它会话仍可正常对话）。
    if (conv && activeStreamConv.value === conv.id) return;
    if (!conv) {
      const r = await createConversation({
        kind: "inbox",
        title: content.slice(0, 14),
        presetId: homePreset.value || undefined,
        workspace: homeWorkspace.value || undefined,
      });
      conv = r.conversation;
      conversations.value.unshift(conv);
    }
    activeConvId.value = conv.id;
    inboxStarted.value = true;
    sessionTitle.value = conv.title || "新会话";

    // 兜底：确保会话工作区与当前所选工作区一致（新建时创建带；已有时若偏离则后端同步）。
    // 让 @ 引用和 Agent 工具的 cwd 都基于用户选的工作区，避免回落到默认 Flock/workspace。
    if (homeWorkspace.value && conv.workspace !== homeWorkspace.value) {
      const prev = conv.workspace;
      conv.workspace = homeWorkspace.value;
      try {
        await setConversationWorkspace(conv.id, homeWorkspace.value);
      } catch (e) {
        conv.workspace = prev; // 后端未同步成功则还原本地值
        console.error("sync conversation workspace failed:", e);
      }
    }

    // 新建会话时，把空态页选的模型/推理/权限应用到该会话。
    if (isNew) {
      try {
        await selectSessionModel(conv.id, {
          provider: homeModel.value.provider,
          model: homeModel.value.model,
          reasoningEffort: homeModel.value.reasoningEffort,
        });
        await setSessionPermission(conv.id, homePermission.value);
      } catch (e) {
        console.error("apply home model/permission failed:", e);
      }
    }
    // 会话态模型/权限刷新到底部栏（含刚应用的值）。
    void loadConvMeta(conv.id);

    // 首条消息后把默认标题替换为消息前缀（避免列表一直显示“新会话”）。
    if (!conv.title || conv.title === "新会话") {
      const t = (displayContent ?? content).trim().slice(0, 16);
      if (t) {
        try {
          await renameConversation(conv.id, t);
          conv.title = t;
          sessionTitle.value = t;
        } catch (e) {
          console.error("rename conversation failed:", e);
        }
      }
    }

    // 本地立即显示 user 消息（写入该会话的历史）
    ;(msgsByConv[conv.id] ??= []).push({ id: `local-${Date.now()}`, conversationId: conv.id, role: "user", content: displayContent ?? content, createdAt: Date.now() });
    activeStreamConv.value = conv.id;
    streamTextByConv[conv.id] = "";
    todoList.value = [];
    procSteps.value = [];
    subagents.value = [];
    const lastConv = conv;
    sendConvId = lastConv.id;
    await sendMessageStreaming(lastConv.id, content, (ev) => {
      if (ev.type === "proc") {
        applyProc(ev.proc);
        return;
      }
      if (ev.type === "delta") {
        // 累积到“发起本次发送的会话”（而非全局），避免切到其它会话时串扰。
        streamTextByConv[lastConv.id] = (streamTextByConv[lastConv.id] ?? "") + ev.text;
      } else if (ev.type === "assistant_message") {
        // 完整 assistant 消息（对齐官方 trajectory：以 assistant/message 为权威）。
        // 同一 turn 内子 Agent 派发后的多段输出会逐条到达，每条输出是独立一条消息。
        // 流式占位（delta 累积）只是预览，最终以完整消息为准，故删除占位、只 commit 这一条。
        delete streamTextByConv[lastConv.id];
        (msgsByConv[lastConv.id] ??= []).push({
          id: `assist-${Date.now()}`,
          conversationId: lastConv.id,
          role: "assistant",
          content: ev.text,
          createdAt: Date.now(),
          turn: ev.turn,
        });
      } else if (ev.type === "message_end") {
        const text = streamTextByConv[lastConv.id] ?? "";
        if (text) {
          (msgsByConv[lastConv.id] ??= []).push({
            id: `assist-${Date.now()}`,
            conversationId: lastConv.id,
            role: "assistant",
            content: text,
            createdAt: Date.now(),
          });
        }
        delete streamTextByConv[lastConv.id];
        if (activeStreamConv.value === lastConv.id) activeStreamConv.value = null;
        // 后端已落库；刷新一次以保证列表/历史一致。
        void refreshConversations();
        // 一轮结束可能派生了子 Agent，刷新“子任务”区块。
        void refreshSubagents();
      } else if (ev.type === "error") {
        (msgsByConv[lastConv.id] ??= []).push({ id: `err-${Date.now()}`, conversationId: lastConv.id, role: "assistant", content: `⚠ ${ev.message}`, createdAt: Date.now() });
        if (activeStreamConv.value === lastConv.id) activeStreamConv.value = null;
      }
    });
  } catch (e) {
    // 用户主动“停止”或“重复发送取代旧 fetch”/连接被中止都属于 AbortError：不是失败，
    // 不显示“发送失败”（保留已回复内容）；仅其它真实异常才提示。
    const isAbort = (e instanceof DOMException && e.name === "AbortError")
      || (e instanceof Error && /aborted/i.test(e.message));
    // 网络/连接层错误（Load failed / Failed to fetch / timeout）：子 Agent 后台运行时
    // 连接可能被浏览器断开，但后端会话仍在继续（SSE 已加心跳保活）。这类不显示“发送失败”
    // 红字，结束流式态即可；数据会落库，重新打开会话可见全量。
    const msg = e instanceof Error ? e.message : String(e)
    const isNetwork = /load failed|failed to fetch|networkerror|network error|the request timed out|timeout/i.test(msg)
    const stopped = activeStreamConv.value === null || activeStreamConv.value !== sendConvId;
    if (!isAbort && !isNetwork && !stopped) {
      // 真实失败仍要可见（写入“发起本次发送的会话”，不污染当前切走的会话）。
      (msgsByConv[sendConvId ?? ""] ??= []).push({
        id: `err-${Date.now()}`,
        conversationId: sendConvId ?? "",
        role: "assistant",
        content: `⚠ 发送失败: ${msg}`,
        createdAt: Date.now(),
      });
      console.error("send failed:", e);
    } else if (isNetwork && !stopped) {
      // 连接中断但会话仍在后台：仅保留已流式内容并结束流式态，不写错误红字。
      console.warn("stream connection lost, session continues in background:", e);
    }
  } finally {
    // 清理本会话的流式状态；若 activeStreamConv 仍指向本会话（异常中止未清理）则复位，避免一直“运行中”。
    if (sendConvId) {
      delete streamTextByConv[sendConvId];
      if (activeStreamConv.value === sendConvId) activeStreamConv.value = null;
    }
    for (const cid of Object.keys(streamTextByConv)) {
      if (activeStreamConv.value === null || activeStreamConv.value !== cid) delete streamTextByConv[cid];
    }
  }
}

function startInbox(text?: string) {
  const raw = text || homeInput.value.trim() || "你好";
  // 与 composer 一致：发送版含 mention/引用路径给 Agent，展示版保持用户输入原文。
  const sender = buildSendContent(raw);
  const display = stripSendExtras(raw);
  homeInput.value = "";
  refChips.value = [];
  attachments.value = [];
  if (editorEls.home) editorEls.home.innerHTML = "";
  void sendInboxText(sender, display);
}

/** 中止当前 Agent 执行：停止 SSE 流式 + 通知后端中止 run，并把状态复位。
 *  已流式输出的文本保留为一条 assistant 消息（“回复到哪里就在哪里停止”），不报失败。 */
function stopGenerating() {
  const cid = activeStreamConv.value;
  // 把已累计的流式内容保留为一条 assistant 消息，避免点击停止后内容消失。
  if (cid && streamTextByConv[cid]) {
    (msgsByConv[cid] ??= []).push({
      id: `assist-${Date.now()}`,
      conversationId: cid,
      role: "assistant",
      content: streamTextByConv[cid],
      createdAt: Date.now(),
    });
  }
  if (cid) stopMessageStream(cid);
  if (activeConvId.value) {
    try {
      void abortConversation(activeConvId.value);
    } catch (e) {
      console.error("abort failed:", e);
    }
  }
  if (cid) delete streamTextByConv[cid];
  activeStreamConv.value = null; // 标记已主动停止，sendInboxText 的 catch 不再报“发送失败”
}

function sendMessage() {
  const raw = composerInput.value.trim();
  if (!raw && !attachments.value.length) return;
  // refChips：@会话 → canonical mention（Agent 可解析注入）；@文件 → 完整路径（Agent 能读）。
  // 界面/历史展示用 readable（@标题 / @文件），不输出 mention ID 与引用路径行。
  // 附件独立于文本（底部附件条），buildSendContent 会把其真实路径随消息告知 Agent。
  const sender = buildSendContent(raw);
  const display = stripSendExtras(raw);
  composerInput.value = "";
  refChips.value = [];
  attachments.value = [];
  if (editorEls.composer) editorEls.composer.innerHTML = "";
  if (mode.value === "inbox") void sendInboxText(sender, display);
  // 其它视图（dms/channels 等）暂为 mock，不发起真实对话。
}

/** 组装“发给后端”的文本：@会话→mention、@文件附完整路径、附件附真实落盘路径（供 Agent 精确引用真实文件）。 */
function buildSendContent(raw: string): string {
  const refPaths = refChips.value.filter((r) => r.fullPath).map((r) => r.fullPath as string);
  const attachPaths = attachments.value.filter((a) => a.path).map((a) => a.path as string);
  let out = appendSessionMentions(raw);
  if (refPaths.length) out += `\n\n[引用文件: ${refPaths.join(", ")}]`;
  if (attachPaths.length) out += `\n\n[附件文件: ${attachPaths.join(", ")}]`;
  return out;
}
/** 界面/历史展示的可读文本：仅保留用户输入原文（去除零宽占位、不注入 mention ID、无引用/附件路径行）。 */
function stripSendExtras(raw: string): string {
  return raw.replace(/\u200B/g, "");
}

function newItem() {
  if (mode.value === "inbox") {
    inboxStarted.value = false;
    sessionTitle.value = "";
    activeConvId.value = null;
    lastInboxConvId.value = null; // 用户点了“新建”，不再恢复上次会话
    homeInput.value = "";
  } else if (mode.value === "agents") {
    // “＋ 新建 Agent”：进入新建编辑态。
    startAgentCreate();
  } else if (mode.value === "channels") {
    // “＋ 新建频道”：输入名称创建。
    startChannelCreate();
  } else if (mode.value === "dms") {
    // “＋ 新的私信”：从 Agent 列表中选择发起私信。
    // 简易方案：弹出 prompt 输入 Agent 名称。
    const name = prompt("发起私信：输入 Agent 名称");
    if (!name || !name.trim()) return;
    const agent = agents.value.find((a) => a.name === name.trim());
    if (!agent) { dmsError.value = `未找到名为「${name.trim()}」的 Agent`; return; }
    void startDmWith(agent);
  } else if (mode.value === "knowledge") {
    // “＋ 新建文档”：进入新建编辑态。
    startDocCreate();
  } else if (mode.value === "boards") {
    // “＋ 新建看板”：输入名称创建。
    startBoardCreate();
  }
}

function greeting(): string {
  const h = new Date().getHours();
  if (h < 6) return "夜深了，要不要先把最要紧的一件事说完";
  if (h < 12) return "早上好，今天想先处理哪一件";
  if (h < 14) return "中午好呀，要不要先休息一下";
  if (h < 18) return "下午好，从哪件小事开始";
  return "晚上好，还有什么需要收尾的";
}

onMounted(() => {
  startApprovalPolling();
  startQuestionPolling();
  onUnmounted(() => { stopApprovalPolling(); stopQuestionPolling(); stopChannelPolling(); stopDmPolling(); });
  void refreshConversations();
  void refreshAgents();
  void refreshChannels();
  void refreshDms();
  void refreshDocs();
  void refreshBoards();
  void (async () => {
    try {
      const r = await fetchMe();
      if (r.ok) currentUser.value = r.user;
    } catch (e) {
      console.error("load current user failed:", e);
    }
  })();
  void (async () => {
    try {
      const c = await fetchConfig();
      if (c.ok && c.config) {
        cfg.value = c.config;
        homePermission.value = c.config.permission;
        if (c.config.model) {
          homeModel.value = {
            ...c.config.model,
            reasoningEffort: c.config.model.reasoningEffort ?? "",
          };
        }
      }
    } catch (e) {
      console.error("load config failed:", e);
    }
    try {
      const cat = await fetchCatalog();
      if (cat.ok) catalog.value = cat.catalog;
    } catch (e) {
      console.error("load catalog failed:", e);
    }
    try {
      const p = await fetchPresets();
      if (p.ok) {
        presetsList.value = p.presets;
        if (p.presets.length && !homePreset.value) {
          // 默认模式：agent preset 列表里标记 default 的（prefer 'standard'）。
          const def = p.presets.find((x) => x.id === "standard") ?? p.presets[0];
          if (def) homePreset.value = def.id;
        }
      }
    } catch (e) {
      console.error("load presets failed:", e);
    }
    try {
      const w = await fetchWorkspaces();
      if (w.ok) {
        workspacesList.value = w.workspaces;
        if (w.workspaces.length && !homeWorkspace.value) {
          homeWorkspace.value = w.workspaces[0].path;
        }
      }
    } catch (e) {
      console.error("load workspaces failed:", e);
    }
  })();
});

watch(
  () => activeConvId.value,
  () => {
    // 会话变化或后端 run 结束后，刷新会话列表（标题/状态）。
    void refreshConversations();
  },
);

// —— Bug4：发送/回复时消息区自动滚动到底部，避免输入内容看不见、回复超框不跟随 ——
watch(
  () => [
    currentMsgs.value,
    (activeConvId.value && streamTextByConv[activeConvId.value]) || "",
    anyStreaming.value,
  ],
  () => {
    void nextTick(scrollChatToBottom);
  },
  // streamTextByConv / msgsByConv 是 reactive 对象；deep 确保数组 push 与文本累积触发。
  { deep: true, flush: "post" },
);

// 离开频道/私信视图时停止消息轮询（Agent 回复轮询只在对应页内进行）。
watch(mode, (m) => {
  if (m !== "channels") stopChannelPolling();
  if (m !== "dms") stopDmPolling();
});
</script>

<template>
  <div class="shell">
    <!-- 左侧图标导航 -->
    <nav class="nav">
      <div class="brand">Flock</div>
      <button
        v-for="m in (['inbox','dms','channels','boards','knowledge','agents'] as NavMode[])"
        :key="m"
        class="nb"
        :class="{ on: mode === m }"
        @click="switchMode(m)"
      >
        <span class="ico">{{ { inbox: '✦', dms: '✉', channels: '#', boards: '▣', knowledge: '☰', agents: '◎' }[m] }}</span>
        {{ { inbox: '对话', dms: '消息', channels: '频道', boards: '看板', knowledge: '知识', agents: 'Agents' }[m] }}
        <span v-if="m === 'dms' && dms.length" class="badge">{{ dms.length }}</span>
      </button>
      <div class="spacer"></div>
      <div class="user-wrap">
        <button class="uav" type="button" @click.stop="userMenuOpen = !userMenuOpen">{{ userAvatarText() }}</button>
        <div class="umenu" :class="{ show: userMenuOpen }" @click="userMenuOpen = false">
          <div class="card"><div class="n">{{ userName() }}</div><div class="e">{{ currentUser?.bio || '本机用户 · Flock' }}</div></div>
          <button type="button" @click.stop="openSettings">设置</button>
          <button type="button" @click.stop="openProfile">个人资料</button>
          <button type="button" @click="openLogDir">打开日志目录</button>
          <button type="button" class="danger" @click="quitApp">退出 Flock</button>
        </div>
      </div>
    </nav>

    <!-- 中间栏：设置页显示设置项导航，否则显示业务列表 -->
    <SettingsNav
      v-if="settingsOpen"
      :active="settingsSection"
      @select="selectSettingsSection"
    />
    <aside v-else class="list">
      <div class="lh">
        <h2>{{ current.title }}</h2>
        <button class="newbtn" type="button" @click="newItem">{{ current.newLabel }}</button>
        <input class="search" v-model="searchQuery" placeholder="搜索会话…" />
      </div>
      <div class="scroll">
        <div
          v-for="(item, i) in current.list"
          :key="i"
          :class="listItemClass(item)"
          class="item"
          @mouseenter="hoverConvId = item.convId ?? null"
          @mouseleave="hoverConvId = null; menuConvId = null"
          @click="mode === 'inbox' ? openExistingInbox(item) : mode === 'agents' ? selectAgentFromList(item) : mode === 'channels' ? selectChannelFromList(item) : mode === 'dms' ? selectDmFromList(item) : mode === 'knowledge' ? selectDocFromList(item) : mode === 'boards' ? selectBoardFromList(item) : switchMode(mode)"
        >
          <div class="aw">
            <div v-if="item.kind !== 'flock'" class="av" :class="{ ch: item.kind === 'channel', ag: item.kind === 'agent' }">
              {{ letter(item) }}
            </div>
            <span v-if="item.status && item.kind !== 'flock'" class="st" :class="item.status"></span>
          </div>
          <div class="ib">
            <div class="it">
              <!-- 重命名中：标题变为可编辑输入框（保留原标题，全选） -->
              <input
                v-if="mode === 'inbox' && renamingId === item.convId"
                :id="`rename-${item.convId}`"
                v-model="renamingText"
                class="rename-input"
                spellcheck="false"
                @keydown.enter.prevent="confirmRename(item.convId!)"
                @keydown.esc.prevent="renamingId = null"
                @blur="confirmRename(item.convId!)"
                @click.stop
              />
              <span v-else class="itit" :class="{ pinned: item.convId && isPinned(item.convId) }">{{ item.title }}</span>
              <span class="itm">{{ item.time || '' }}</span>
            </div>
            <div class="isub" :class="item.subClass">{{ item.sub }}</div>
            <div v-if="item.task" class="chip" :class="item.task">{{ item.taskLabel }}</div>
          </div>
          <!-- hover / 菜单展开时显示 “…” 按钮 -->
          <button
            v-if="mode === 'inbox' && (hoverConvId === item.convId || menuConvId === item.convId)"
            class="item-more"
            type="button"
            @click.stop="toggleMenu(item)"
          >⋯</button>
          <!-- “…” 下拉菜单 -->
          <div
            v-if="mode === 'inbox' && menuConvId === item.convId"
            class="item-menu"
            @click.stop
          >
            <button type="button" @click="togglePin(item)">{{ item.convId && isPinned(item.convId) ? '取消置顶' : '置顶会话' }}</button>
            <button type="button" @click="startRename(item)">重命名</button>
          </div>
        </div>
      </div>
    </aside>

    <!-- 主区：设置页显示设置详情，否则显示业务主区 -->
    <SettingsView
      v-if="settingsOpen"
      :section="settingsSection"
      @open-document="openSettingsFile"
    />
    <main v-else class="main">
      <div class="top" v-show="!(mode === 'inbox' && !inboxStarted)">
        <div class="tt"><span class="hash">{{ current.prefix }}</span><span>{{ titleName }}</span></div>
        <div class="pills" v-html="current.pills"></div>
        <div class="tabs" :class="{ hide: !current.tabs }">
          <button class="tab on" type="button">对话</button>
          <button class="tab" type="button">看板</button>
          <button class="tab" type="button">知识</button>
        </div>
      </div>

      <div
        v-if="current.banner"
        class="banner show"
        :class="{ fail: current.banner.type === 'fail' }"
      >
        <span>{{ current.banner.text }}</span>
        <button type="button">{{ current.banner.action }}</button>
      </div>

      <div class="content">
        <!-- 空首页 -->
        <div v-if="mode === 'inbox' && !inboxStarted" class="home show">
          <div class="home-inner">
            <div class="greet">{{ greeting() }}</div>
            <div class="box">
              <button class="proj-btn" type="button" @click="pickProjectDir">
                📁 {{ homeWorkspace ? homeWorkspace.split(/[\\/]/).pop() : "选择工作空间 ▾" }}
              </button>
              <div class="cta-editor home-editor" contenteditable="true" spellcheck="false" data-placeholder="向 Flock 提问，使用 @ 添加上下文，使用 / 选择命令或能力" :ref="(el) => (editorEls.home = el as HTMLElement | null)" @input="onEditorInput('home', ($event.currentTarget as HTMLElement).innerText)" @keydown="onEditorKeydown('home', $event)"></div>
              <!-- 附件条：独立于文本流，显示已添加附件（光标不与附件交互，避免 contenteditable 光标问题） -->
              <div v-if="attachments.length" class="attach-bar">
                <span v-for="(a, i) in attachments" :key="a.token" class="attach-token">
                  <span class="attach-name">{{ a.name }}</span>
                  <button type="button" class="attach-del" title="移除附件" @click.stop="removeAttachment(i)">×</button>
                </span>
              </div>
              <div v-if="commandOpen || atOpen" class="home-menu">
                <template v-if="commandOpen && commandFiltered.length">
                  <div class="menu-group-title">命令</div>
                  <button
                    v-for="c in commandFiltered"
                    :key="'c' + c.name"
                    type="button"
                    class="cmd-item"
                    @mousedown.prevent="pickCommand(c)"
                  >
                    <span class="cmd-name">/{{ c.name }}</span>
                    <span class="cmd-desc">{{ c.description }}</span>
                  </button>
                </template>
                <template v-if="commandOpen && skillFiltered.length">
                  <div class="menu-group-title">技能</div>
                  <button
                    v-for="s in skillFiltered"
                    :key="'skh' + (s.name || s.id)"
                    type="button"
                    class="cmd-item"
                    @mousedown.prevent="pickSkill(s)"
                  >
                    <span class="cmd-name">/{{ s.name || s.id }}</span>
                    <span class="cmd-desc">{{ s.description }}</span>
                  </button>
                </template>
                <div v-if="atOpen && atFileFiltered.length" class="menu-group-title">文件</div>
                <button
                  v-for="c in atFileFiltered"
                  v-show="atOpen"
                  :key="'af' + c.label"
                  type="button"
                  class="cmd-item"
                  @mousedown.prevent="pickAt(c)"
                >
                  <span class="cmd-name">@{{ c.label }}</span>
                  <span class="cmd-desc">{{ c.sub }}</span>
                </button>
                <div v-if="atOpen && atSessionFiltered.length" class="menu-group-title">会话</div>
                <button
                  v-for="c in atSessionFiltered"
                  v-show="atOpen"
                  :key="'as' + c.label"
                  type="button"
                  class="cmd-item"
                  @mousedown.prevent="pickAt(c)"
                >
                  <span class="cmd-name">@{{ c.label }}</span>
                  <span class="cmd-desc">{{ c.sub }}</span>
                </button>
              </div>
              <div class="box-bar">
                <button class="mini plus-mini" type="button" title="附加文件" @click="openFilePicker">＋</button>
                <select v-model="homePreset" class="mini-select" title="模式">
                  <option v-for="p in presetsList" :key="p.id" :value="p.id">{{ p.name }}</option>
                </select>
                <select v-model="homePermission" class="mini-select" title="权限">
                  <option v-for="p in cfg?.presets ?? ['workspace-write','read-only','danger-full-access']" :key="p" :value="p">{{ presets[p] ?? p }}</option>
                </select>
                <select v-model="homeModel.reasoningEffort" class="mini-select" title="推理级别">
                  <option value="">默认</option>
                  <option v-for="r in catalog?.reasoningEfforts ?? ['off','low','high','max']" :key="r" :value="r">{{ rLabel[r] ?? r }}</option>
                </select>
                <select class="mini-select" title="模型" style="max-width:140px"
                  :value="homeModel.provider + '::' + homeModel.model"
                  @change="onHomeModelChange(($event.target as HTMLSelectElement).value)">
                  <template v-for="g in modelGroups" :key="g.provider">
                    <optgroup :label="providerLabel(g.provider)">
                      <option v-for="m in g.models" :key="'h' + g.provider + ':' + m.id" :value="g.provider + '::' + m.id">{{ m.name }}</option>
                    </optgroup>
                  </template>
                  <option v-if="!catalog?.models?.length" value="deepseek-official::deepseek-v4-flash">DeepSeek-V4-Flash</option>
                </select>
                <button class="send-round on" type="button" @click="startInbox()">↑</button>
              </div>
            </div>
            <div class="sugs">
              <button class="sug" type="button" @click="startInbox('周报总结')">周报总结</button>
              <button class="sug" type="button" @click="startInbox('报错修复')">报错修复</button>
              <button class="sug" type="button" @click="startInbox('PPT 制作')">PPT 制作</button>
              <button class="sug" type="button" @click="startInbox('闲时任务')">闲时任务</button>
            </div>
          </div>
        </div>

        <!-- 看板视图 -->
        <div v-else-if="mode === 'boards'" class="board-page">
          <template v-if="activeBoard">
            <div class="ch-head">
              <div class="ch-info">
                <h1>▣ {{ activeBoard.name }}</h1>
                <div v-if="activeBoard.description" class="ch-desc">{{ activeBoard.description }}</div>
              </div>
              <div class="ch-actions">
                <button class="btn danger" type="button" @click="removeActiveBoard">删除</button>
              </div>
            </div>
            <div v-if="boardError" class="af-error">{{ boardError }}</div>
            <div class="board show">
              <div class="col" v-for="col in ([['todo','待办'],['doing','进行中'],['done','完成']] as [string,string][])" :key="col[0]">
                <h3>{{ col[1] }} <span>{{ (boardTasksByStatus[col[0]] || []).length }}</span></h3>
                <div
                  v-for="t in (boardTasksByStatus[col[0]] || [])"
                  :key="t.id"
                  class="kc"
                >
                  <div>{{ t.title }}</div>
                  <div class="w" :class="{ h: t.assigneeType === 'user' }">
                    {{ taskAssigneeLabel(t) || '未指派' }}
                  </div>
                  <div class="kc-actions">
                    <button v-if="col[0] !== 'todo'" class="kc-btn" type="button" @click="moveTask(t, 'todo')">← 待办</button>
                    <button v-if="col[0] === 'todo'" class="kc-btn" type="button" @click="moveTask(t, 'doing')">进行 →</button>
                    <button v-if="col[0] === 'doing'" class="kc-btn" type="button" @click="moveTask(t, 'done')">完成 →</button>
                    <button v-if="col[0] === 'done'" class="kc-btn danger" type="button" @click="moveTask(t, 'doing')">↩ 重开</button>
                    <!-- 卡片快速指派/改派 -->
                    <select class="kc-assign" :value="t.assigneeType + ':' + (t.assigneeId || '')" @change="onTaskAssignChange($event, t)">
                      <option value="">未指派</option>
                      <option value="user:me">用户（你）</option>
                      <option v-for="a in agents" :key="a.id" :value="'agent:' + a.id">{{ a.name }}</option>
                    </select>
                    <button class="kc-btn danger" type="button" @click="removeBoardTask(t)">✕</button>
                  </div>
                </div>
                <div v-if="!(boardTasksByStatus[col[0]] || []).length" class="ch-empty">暂无任务</div>
              </div>
            </div>
            <!-- 添加任务 -->
            <div class="ch-composer">
              <div class="ch-input-wrap">
                <div class="board-add-row">
                  <input
                    v-model="boardTaskInput"
                    class="ch-input"
                    placeholder="添加任务…（回车创建）"
                    @keydown.enter.prevent="addBoardTask"
                  />
                  <select v-model="boardAssignKey" class="ch-assign-select">
                    <option value="">未指派</option>
                    <option value="user:me">用户（你）</option>
                    <option v-for="a in agents" :key="a.id" :value="'agent:' + a.id">{{ a.name }}</option>
                  </select>
                  <button class="send-round" type="button" @click="addBoardTask" :disabled="!boardTaskInput.trim()">＋</button>
                </div>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="agent-empty">
              <p v-if="boardError" class="af-error">{{ boardError }}</p>
              <p v-else>请从左侧列表选择一个看板，或点击「＋ 新建看板」创建。</p>
            </div>
          </template>
        </div>

        <!-- Agent 页 -->
        <div v-else-if="current.showAgent" class="agent-page show">
          <template v-if="agentEditing !== null">
            <!-- 新建/编辑 Agent 表单 -->
            <div class="agent-head">
              <div class="bigav">{{ agentForm.name ? agentForm.name.slice(0,1).toUpperCase() : '?' }}</div>
              <div class="ah">
                <h1>{{ agentEditing === '' ? '新建 Agent' : '编辑 Agent' }}</h1>
              </div>
            </div>
            <div class="agent-form">
              <div class="af-row">
                <label>名称</label>
                <input v-model="agentForm.name" placeholder="Agent 名称" class="af-input" />
              </div>
              <div class="af-row">
                <label>描述</label>
                <input v-model="agentForm.description" placeholder="简短描述该 Agent 的角色" class="af-input" />
              </div>
              <div class="af-row">
                <label>Provider</label>
                <input v-model="agentForm.provider" placeholder="deepseek-official" class="af-input" />
              </div>
              <div class="af-row">
                <label>模型</label>
                <input v-model="agentForm.model" placeholder="deepseek-v4-flash" class="af-input" />
              </div>
              <div class="af-row">
                <label>能力</label>
                <input v-model="agentForm.abilities" placeholder="用逗号分隔，如：写作, 分析, 编程" class="af-input" />
              </div>
              <div class="af-row">
                <label>提示词</label>
                <textarea v-model="agentForm.prompt" placeholder="自由编辑的提示词（身份说明、行为约束）" class="af-textarea" rows="3"></textarea>
              </div>
              <div class="af-row">
                <label>系统提示词</label>
                <textarea v-model="agentForm.systemPrompt" placeholder="底层的 system_prompt（覆盖 preset）" class="af-textarea" rows="3"></textarea>
              </div>
              <div v-if="agentFormError" class="af-error">{{ agentFormError }}</div>
              <div class="af-actions">
                <button class="btn pri" type="button" :disabled="agentFormBusy" @click="saveAgent">
                  {{ agentFormBusy ? '保存中…' : '保存' }}
                </button>
                <button class="btn" type="button" @click="cancelAgentEdit">取消</button>
              </div>
            </div>
          </template>
          <template v-else-if="activeAgent">
            <!-- Agent 详情浏览 -->
            <div class="agent-head">
              <div class="bigav">{{ activeAgent.name.slice(0,1).toUpperCase() }}<span class="st idle" style="right:2px;bottom:2px;border-color:var(--bg)"></span></div>
              <div class="ah">
                <h1>{{ activeAgent.name }}</h1>
                <div v-if="activeAgent.description" class="desc">{{ activeAgent.description }}</div>
                <div class="meta-row">
                  <span class="pill">模型 {{ activeAgent.model }}</span>
                  <span v-if="activeAgent.abilities?.length" class="pill">能力 · {{ activeAgent.abilities.join(' / ') }}</span>
                  <span v-if="activeAgent.prompt" class="pill">有自定义提示词</span>
                </div>
              </div>
              <div class="actions">
                <button class="btn pri" type="button" @click="startDmWith(activeAgent)">发起私信</button>
                <button class="btn" type="button" @click="startAgentEdit">编辑</button>
                <button class="btn danger" type="button" :disabled="agentFormBusy" @click="removeActiveAgent">删除</button>
              </div>
            </div>
            <div v-if="activeAgent.prompt" class="af-section">
              <div class="sec-title">提示词</div>
              <div class="af-prompt-text">{{ activeAgent.prompt }}</div>
            </div>
            <div v-if="activeAgent.systemPrompt" class="af-section">
              <div class="sec-title">系统提示词</div>
              <div class="af-prompt-text">{{ activeAgent.systemPrompt }}</div>
            </div>
            <div class="sec-title">元信息</div>
            <div class="af-meta">
              <span>ID: {{ activeAgent.id }}</span>
              <span>Provider: {{ activeAgent.provider }}</span>
              <span>Model: {{ activeAgent.model }}</span>
              <span>创建于 {{ new Date(activeAgent.createdAt).toLocaleString() }}</span>
            </div>
          </template>
          <template v-else>
            <!-- 未选中 Agent → 提示 -->
            <div class="agent-empty">
              <p v-if="agentsError" class="af-error">{{ agentsError }}</p>
              <p v-else>请从左侧列表选择一个 Agent 查看详情，或点击「＋ 新建 Agent」创建。</p>
            </div>
          </template>
        </div>

        <!-- 频道视图 -->
        <div v-else-if="mode === 'channels'" class="channel-page">
          <template v-if="activeChannel">
            <div class="ch-head">
              <div class="ch-info">
                <h1># {{ activeChannel.name }}</h1>
                <div v-if="activeChannel.description" class="ch-desc">{{ activeChannel.description }}</div>
              </div>
              <div class="ch-actions">
                <button class="btn" type="button" @click="channelMemberOpen = !channelMemberOpen">
                  {{ channelMemberOpen ? '收起成员' : '成员管理' }}
                </button>
                <button class="btn danger" type="button" @click="removeActiveChannel">删除</button>
              </div>
            </div>
            <!-- 成员管理面板 -->
            <div v-if="channelMemberOpen" class="ch-members-panel">
              <div class="ch-members-list">
                <div class="sec-title">当前成员</div>
                <div class="ch-member-row" v-for="m in channelDetail?.members ?? []" :key="m.memberId">
                  <span class="ch-member-type">{{ m.memberType === 'user' ? '👤' : '🤖' }}</span>
                  <span>{{ m.memberType === 'user' ? channelSenderName() : (agents.find(a => a.id === m.memberId)?.name || m.memberId) }}</span>
                  <button v-if="m.memberType === 'agent'" class="btn danger small" @click="removeAgentFromChannel(m)">移除</button>
                </div>
              </div>
              <div class="ch-add-agent">
                <div class="sec-title">添加 Agent 到频道</div>
                <div class="ch-avail-agents">
                  <div v-for="a in agents" :key="a.id" class="ch-agent-pick" @click="addAgentToChannel(a)">
                    <span class="ch-agent-name">{{ a.name }}</span>
                    <span class="ch-agent-desc">{{ a.description || a.model }}</span>
                  </div>
                  <div v-if="!agents.length" class="ch-empty">暂无可用 Agent，请先创建</div>
                </div>
              </div>
            </div>
            <!-- 频道消息区 -->
            <div class="ch-msgs">
              <div v-for="m in channelMsgs" :key="m.id" class="msg" :class="m.senderType === 'user' ? 'human' : 'flock'">
                <div class="ma">{{ m.senderType === 'user' ? channelSenderName().slice(0,1).toUpperCase() : channelSenderLabel(m).slice(0,1).toUpperCase() }}</div>
                <div>
                  <div class="meta">
                    <strong>{{ channelSenderLabel(m) }}</strong>
                    <span> · {{ channelTime(m.createdAt) }}</span>
                  </div>
                  <div class="bub" style="white-space:pre-wrap">{{ m.content }}</div>
                </div>
              </div>
              <div v-if="!channelMsgs.length" class="ch-empty">暂无消息，发送第一条消息开始对话。</div>
            </div>
            <!-- 频道输入框 -->
            <div class="ch-composer">
              <div class="ch-input-wrap">
                <div style="position:relative;flex:1">
                  <input
                    v-model="channelInput"
                    class="ch-input"
                    placeholder="写消息…（@Agent名 可定向派发）"
                    @keydown.enter.prevent="sendChannelMessage"
                    @input="onChannelInput"
                  />
                  <!-- @Agent 补全菜单 -->
                  <div v-if="chAtOpen && chAtFiltered.length" class="ch-at-menu">
                    <button
                      v-for="a in chAtFiltered"
                      :key="a.id"
                      type="button"
                      class="ch-at-item"
                      @mousedown.prevent="pickChannelAt(a)"
                    >@ {{ a.name }} <span class="ch-at-desc">{{ a.description || a.model }}</span></button>
                  </div>
                </div>
                <button class="send-round" type="button" @click="sendChannelMessage" :disabled="!channelInput.trim()">↑</button>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="agent-empty">
              <p v-if="channelsError" class="af-error">{{ channelsError }}</p>
              <p v-else>请从左侧列表选择一个频道，或点击「＋ 新建频道」创建。</p>
            </div>
          </template>
        </div>

        <!-- 私信视图 -->
        <div v-else-if="mode === 'dms'" class="channel-page">
          <template v-if="activeDm">
            <div class="ch-head">
              <div class="ch-info">
                <h1>@ {{ activeDmAgent?.name || '私信' }}</h1>
                <div v-if="activeDmAgent?.description" class="ch-desc">{{ activeDmAgent.description }}</div>
              </div>
              <div class="ch-actions">
                <button class="btn danger" type="button" @click="removeActiveDm">删除对话</button>
              </div>
            </div>
            <!-- 私信消息区 -->
            <div class="ch-msgs">
              <div v-for="m in dmMsgs" :key="m.id" class="msg" :class="m.senderType === 'user' ? 'human' : 'flock'">
                <div class="ma">{{ m.senderType === 'user' ? (currentUser?.nickname || '你').slice(0,1).toUpperCase() : (activeDmAgent?.name || 'A').slice(0,1).toUpperCase() }}</div>
                <div>
                  <div class="meta">
                    <strong>{{ dmSenderLabel(m) }}</strong>
                    <span> · {{ dmTime(m.createdAt) }}</span>
                  </div>
                  <div class="bub" style="white-space:pre-wrap">{{ m.content }}</div>
                </div>
              </div>
              <div v-if="!dmMsgs.length" class="ch-empty">暂无消息，发送第一条私信开始对话。</div>
            </div>
            <!-- 私信输入框 -->
            <div class="ch-composer">
              <div class="ch-input-wrap">
                <input
                  v-model="dmInput"
                  class="ch-input"
                  placeholder="发消息…"
                  @keydown.enter.prevent="sendDmMessage"
                />
                <button class="send-round" type="button" @click="sendDmMessage" :disabled="!dmInput.trim()">↑</button>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="agent-empty">
              <p v-if="dmsError" class="af-error">{{ dmsError }}</p>
              <p v-else>暂无私信。点击「＋ 新的私信」或从 Agents 详情页发起私信。</p>
            </div>
          </template>
        </div>

        <!-- 知识库视图 -->
        <div v-else-if="mode === 'knowledge'" class="agent-page show">
          <template v-if="docEditing !== null">
            <!-- 新建/编辑文档 -->
            <div class="agent-head">
              <div class="bigav">☰</div>
              <div class="ah">
                <h1>{{ docEditing === '' ? '新建文档' : '编辑文档' }}</h1>
              </div>
            </div>
            <div class="agent-form">
              <div class="af-row">
                <label>标题</label>
                <input v-model="docForm.title" placeholder="文档标题" class="af-input" />
              </div>
              <div class="af-row">
                <label>内容</label>
                <textarea v-model="docForm.content" placeholder="正文（Markdown 或纯文本）" class="af-textarea" rows="12"></textarea>
              </div>
              <div v-if="docError" class="af-error">{{ docError }}</div>
              <div class="af-actions">
                <button class="btn pri" type="button" :disabled="docBusy" @click="saveDoc">
                  {{ docBusy ? '保存中…' : '保存' }}
                </button>
                <button class="btn" type="button" @click="cancelDocEdit">取消</button>
              </div>
            </div>
          </template>
          <template v-else-if="activeDoc">
            <!-- 文档详情 -->
            <div class="agent-head">
              <div class="bigav">☰</div>
              <div class="ah">
                <h1>{{ activeDoc.title }}</h1>
                <div class="meta-row">
                  <span class="pill">更新于 {{ docTime(activeDoc.updatedAt) }}</span>
                </div>
              </div>
              <div class="actions">
                <button class="btn" type="button" @click="startDocEdit">编辑</button>
                <button class="btn danger" type="button" :disabled="docBusy" @click="removeActiveDoc">删除</button>
              </div>
            </div>
            <div class="af-section">
              <div class="af-prompt-text">{{ activeDoc.content || '（空文档）' }}</div>
            </div>
          </template>
          <template v-else>
            <div class="agent-empty">
              <p v-if="docsError" class="af-error">{{ docsError }}</p>
              <p v-else>知识库暂无文档。点击「＋ 新建目录 / 文档」创建。</p>
            </div>
          </template>
        </div>

        <!-- 对话视图（消息时间线） -->
        <div v-else class="chat" ref="chatEl">
          <!-- inbox：真实后端消息 + 流式增量 -->
          <template v-if="mode === 'inbox'">
            <div
              v-for="m in currentMsgs"
              :key="m.id"
              class="msg"
              :class="m.role === 'user' ? 'human' : 'flock'"
            >
              <div class="ma">{{ m.role === "user" ? "你" : "FL" }}</div>
              <div>
                <div class="meta"><strong>{{ m.role === "user" ? "你" : "Flock" }}</strong></div>
                <!-- Agent 流式回复中：在头像/名字下方显示“正在思考中…”动效 -->
                <div v-if="m.id === '__streaming__'" class="thinking">
                  <span class="dot"></span><span class="dot"></span><span class="dot"></span>
                  <em>正在思考中…</em>
                </div>
                <div class="bub" style="white-space:pre-wrap">{{ m.content }}</div>
              </div>
              <!-- 内联子任务：该条 assistant 消息（turn）派生的子 Agent，只在该 turn 的第一条消息旁显示一次 -->
              <div v-if="m.role === 'assistant' && msgInlineSubagents(m).length" class="subagent-card">
                <div class="subagent-head">
                  <span class="subagent-title">子任务</span>
                  <span class="subagent-count">{{ msgInlineSubagents(m).length }}</span>
                </div>
                <template v-for="s in msgInlineSubagents(m)" :key="s.id">
                  <div
                    class="subagent-row"
                    :class="{ active: expandedSubagentId === s.id }"
                    @click="toggleSubagentTrajectory(s)"
                  >
                    <span class="sa-st" :class="s.activity === 'running' ? 'run' : 'idle'">
                      <span v-if="s.activity === 'running'" class="pc-spin"></span>
                      <span v-else>·</span>
                    </span>
                    <span class="sa-label">{{ s.label }}</span>
                    <span class="sa-mode">{{ s.mode === 'continuable' ? '可续' : '一次性' }}</span>
                    <span class="sa-caret">{{ expandedSubagentId === s.id ? '▴' : '▾' }}</span>
                  </div>
                  <!-- 展开的子任务轨迹：思考 / 工具调用 / 文本输出 -->
                  <div v-if="expandedSubagentId === s.id" class="subagent-trajectory">
                    <div v-if="subagentTrajectoryLoading[s.id]" class="traj-loading">加载中…</div>
                    <template v-else-if="subagentTrajectories[s.id]?.length">
                      <div
                        v-for="(t, ti) in subagentTrajectories[s.id]"
                        :key="ti"
                        class="traj-block"
                        :class="t.kind"
                      >
                        <div v-if="t.kind === 'reasoning'" class="traj-head">思考</div>
                        <div v-else-if="t.kind === 'tool'" class="traj-head">
                          {{ t.type === 'tool-call' ? '⚙ ' + (t.name || 'tool') : (t.error ? '✕ ' : '✓ ') + (t.name || 'tool') }}
                        </div>
                        <div v-else class="traj-head">输出</div>
                        <div v-if="t.text" class="traj-body" style="white-space:pre-wrap">{{ t.text }}</div>
                        <div v-else-if="t.arguments" class="traj-body" style="white-space:pre-wrap; font-family:monospace">{{ t.arguments }}</div>
                      </div>
                    </template>
                    <div v-else class="traj-empty">暂无轨迹</div>
                  </div>
                </template>
              </div>
            </div>
          </template>
          <!-- Agent 过程步骤条：工具/命令/压缩/重试等“干活”小结，等待期也能看到进展 -->
          <div v-if="procSteps.length" class="proc-steps">
            <div v-for="p in procSteps" :key="p.id" class="proc-chip" :class="p.status">
              <span class="pc-ic">{{ p.icon }}</span>
              <span class="pc-label">{{ p.label }}</span>
              <span v-if="p.status === 'running'" class="pc-spin"></span>
              <span v-else-if="p.status === 'done'" class="pc-ok">✓</span>
              <span v-else-if="p.status === 'fail'" class="pc-err">✕</span>
              <span v-if="p.note" class="pc-note">{{ p.note }}</span>
            </div>
          </div>
          <!-- 无归属子任务（旧数据/未关联 turn）：仍以聚合块显示在末尾，避免丢失 -->
          <div v-if="orphanSubagents().length" class="subagent-card">
            <div class="subagent-head">
              <span class="subagent-title">子任务</span>
              <span class="subagent-count">{{ orphanSubagents().length }}</span>
            </div>
            <template v-for="s in orphanSubagents()" :key="s.id">
              <div
                class="subagent-row"
                :class="{ active: expandedSubagentId === s.id }"
                @click="toggleSubagentTrajectory(s)"
              >
                <span class="sa-st" :class="s.activity === 'running' ? 'run' : 'idle'">
                  <span v-if="s.activity === 'running'" class="pc-spin"></span>
                  <span v-else>·</span>
                </span>
                <span class="sa-label">{{ s.label }}</span>
                <span class="sa-mode">{{ s.mode === 'continuable' ? '可续' : '一次性' }}</span>
                <span class="sa-caret">{{ expandedSubagentId === s.id ? '▴' : '▾' }}</span>
              </div>
              <div v-if="expandedSubagentId === s.id" class="subagent-trajectory">
                <div v-if="subagentTrajectoryLoading[s.id]" class="traj-loading">加载中…</div>
                <template v-else-if="subagentTrajectories[s.id]?.length">
                  <div
                    v-for="(t, ti) in subagentTrajectories[s.id]"
                    :key="ti"
                    class="traj-block"
                    :class="t.kind"
                  >
                    <div v-if="t.kind === 'reasoning'" class="traj-head">思考</div>
                    <div v-else-if="t.kind === 'tool'" class="traj-head">
                      {{ t.type === 'tool-call' ? '⚙ ' + (t.name || 'tool') : (t.error ? '✕ ' : '✓ ') + (t.name || 'tool') }}
                    </div>
                    <div v-else class="traj-head">输出</div>
                    <div v-if="t.text" class="traj-body" style="white-space:pre-wrap">{{ t.text }}</div>
                    <div v-else-if="t.arguments" class="traj-body" style="white-space:pre-wrap; font-family:monospace">{{ t.arguments }}</div>
                  </div>
                </template>
                <div v-else class="traj-empty">暂无轨迹</div>
              </div>
            </template>
          </div>
          <!-- 其它视图：静态 mock -->
          <div v-else v-html="current.messages"></div>
        </div>
      </div>

      <!-- 输入区：空态首页用中间大框（上面），一旦开始对话/新建才显示底部 composer -->
      <div
        v-if="!(mode === 'inbox' && !inboxStarted) && !current.showBoard && !current.showAgent && !current.showKnowledge && mode !== 'channels' && mode !== 'dms'"
        class="composer"
      >
        <!-- Agent 待办清单：输入框上方；默认折叠摘要，点击展开详情 -->
        <div v-if="todoList.length" class="todo-card">
          <button
            type="button"
            class="todo-toggle"
            :class="{ open: todoExpanded }"
            @click="todoExpanded = !todoExpanded"
          >
            <span class="todo-summary">
              任务
              <span v-if="todoCounts.done" class="cnt done">{{ todoCounts.done }} 完成</span>
              <span v-if="todoCounts.run" class="cnt run">{{ todoCounts.run }} 进行</span>
              <span v-if="todoCounts.wait" class="cnt wait">{{ todoCounts.wait }} 等待</span>
              <span v-if="todoCounts.other" class="cnt wait">{{ todoCounts.other }}</span>
            </span>
            <span class="todo-caret">{{ todoExpanded ? "▾" : "▸" }}</span>
          </button>
          <div v-if="todoExpanded" class="todo-list">
            <div v-for="(t, i) in todoList" :key="i" class="todo-item" :class="t.status">
              <span v-if="t.status === 'completed'" class="st done">✓</span>
              <span v-else-if="t.status === 'in_progress'" class="st run"><span class="spin"></span></span>
              <span v-else class="st wait"><span class="dash"></span></span>
              <span class="txt">{{ t.content }}</span>
            </div>
          </div>
        </div>
        <div class="box">
          <div v-if="commandOpen" class="cmd-menu">
            <template v-if="commandFiltered.length">
              <div class="menu-group-title">命令</div>
              <button
                v-for="c in commandFiltered"
                :key="'cm' + c.name"
                type="button"
                class="cmd-item"
                @mousedown.prevent="pickCommand(c)"
              >
                <span class="cmd-name">/{{ c.name }}</span>
                <span class="cmd-desc">{{ c.description }}</span>
              </button>
            </template>
            <template v-if="skillFiltered.length">
              <div class="menu-group-title">技能</div>
              <button
                v-for="s in skillFiltered"
                :key="'sk' + (s.name || s.id)"
                type="button"
                class="cmd-item"
                @mousedown.prevent="pickSkill(s)"
              >
                <span class="cmd-name">/{{ s.name || s.id }}</span>
                <span class="cmd-desc">{{ s.description }}</span>
              </button>
            </template>
          </div>
          <div v-else-if="atOpen" class="cmd-menu">
            <div v-if="atFileFiltered.length" class="menu-group-title">文件</div>
            <button
              v-for="c in atFileFiltered"
              :key="'af' + c.label"
              type="button"
              class="cmd-item"
              @mousedown.prevent="pickAt(c)"
            >
              <span class="cmd-name">@{{ c.label }}</span>
              <span class="cmd-desc">{{ c.sub }}</span>
            </button>
            <div v-if="atSessionFiltered.length" class="menu-group-title">会话</div>
            <button
              v-for="c in atSessionFiltered"
              :key="'as' + c.label"
              type="button"
              class="cmd-item"
              @mousedown.prevent="pickAt(c)"
            >
              <span class="cmd-name">@{{ c.label }}</span>
              <span class="cmd-desc">{{ c.sub }}</span>
            </button>
          </div>
          <div
            class="cta cta-editor"
            contenteditable="true"
            spellcheck="false"
            :data-placeholder="current.placeholder"
            :ref="(el) => (editorEls.composer = el as HTMLElement | null)"
            @input="onEditorInput('composer', ($event.currentTarget as HTMLElement).innerText)"
            @blur="closeCommandMenu"
            @keydown="onEditorKeydown('composer', $event)"
          ></div>
          <!-- 附件条：独立于文本流，显示已添加附件（光标不与附件交互，避免 contenteditable 光标问题） -->
          <div v-if="attachments.length" class="attach-bar">
            <span v-for="(a, i) in attachments" :key="a.token" class="attach-token">
              <span class="attach-name">{{ a.name }}</span>
              <button type="button" class="attach-del" title="移除附件" @click.stop="removeAttachment(i)">×</button>
            </span>
          </div>
          <div class="box-bar">
            <button class="mini plus-mini" type="button" title="附加文件" @click="openFilePicker">＋</button>
            <select
              class="mini-select"
              title="权限"
              :value="convPermission ?? 'workspace-write'"
              @change="setConvPermission(($event.target as HTMLSelectElement).value)"
            >
              <option v-for="p in cfg?.presets ?? ['workspace-write','read-only','danger-full-access']" :key="p" :value="p">{{ presets[p] ?? p }}</option>
            </select>
            <select
              class="mini-select"
              title="推理级别"
              :value="convModel?.reasoningEffort ?? ''"
              @change="setConvModel({ provider: convModel?.provider ?? 'deepseek-official', model: convModel?.model ?? 'deepseek-v4-flash', reasoningEffort: ($event.target as HTMLSelectElement).value || undefined })"
            >
              <option value="">默认</option>
              <option v-for="r in catalog?.reasoningEfforts ?? ['off','low','high','max']" :key="r" :value="r">{{ rLabel[r] ?? r }}</option>
            </select>
            <select
              class="mini-select"
              title="模型"
              :value="(convModel?.provider ?? 'deepseek-official') + '::' + (convModel?.model ?? '')"
              @change="onConvModelChange(($event.target as HTMLSelectElement).value)"
            >
              <template v-for="g in modelGroups" :key="g.provider">
                <optgroup :label="providerLabel(g.provider)">
                  <option v-for="m in g.models" :key="'c' + g.provider + ':' + m.id" :value="g.provider + '::' + m.id">{{ m.name }}</option>
                </optgroup>
              </template>
            </select>
            <button
              class="send-round on"
              :class="{ stop: streamingCurrent }"
              type="button"
              :title="streamingCurrent ? '停止' : '发送'"
              @click="streamingCurrent ? stopGenerating() : sendMessage()"
            >
              <span v-if="streamingCurrent" class="stop-spin"></span>
              <span v-else>↑</span>
            </button>
          </div>
          <div v-if="approvalVisible && currentApprovals.length" class="approval-overlay" @click.stop>
            <div class="approval-overlay-title">⚠ 需要你的许可</div>
            <div v-for="a in currentApprovals" :key="a.id" class="approval-overlay-row">
              <div class="approval-overlay-desc">
                <strong>{{ a.toolName }}</strong>
                <span v-if="a.reason" class="approval-overlay-reason">{{ a.reason }}</span>
              </div>
              <div class="approval-overlay-actions">
                <button type="button" class="btn" @click="handleApprovalDecision(a, 'reject')">拒绝</button>
                <button type="button" class="btn pri" @click="handleApprovalDecision(a, 'allow-once')">允许一次</button>
              </div>
            </div>
          </div>
          <!-- 用户决策窗口：Agent 用 ask_user_question 询问方案/问题，覆盖底部输入框，不阻塞其它操作 -->
          <div v-if="questionVisible && currentQuestionSession" class="question-overlay" @click.stop>
            <div class="question-header">
              <span class="question-title">需要你的决定</span>
              <span v-if="(currentQuestionSession!.questions?.length ?? 0) > 1" class="question-progress">
                {{ questionIdx + 1 }} / {{ currentQuestionSession!.questions?.length }}
              </span>
            </div>
            <template v-if="currentQuestion">
              <div class="question-text">
                {{ currentQuestion.question }}
                <span v-if="currentQuestion.detail" class="question-detail">{{ currentQuestion.detail }}</span>
              </div>
              <div v-if="currentQuestion.options?.length" class="question-options">
                <button
                  v-for="o in currentQuestion.options"
                  :key="o.label"
                  type="button"
                  class="q-option"
                  :class="{ on: (questionAnswer().selected.includes(o.label)) }"
                  @click="toggleQuestionOpt(o.label)"
                >
                  <span class="q-check">{{ questionAnswer().selected.includes(o.label) ? '✓' : '' }}</span>
                  <span class="q-label">{{ o.label }}</span>
                  <span v-if="o.description" class="q-desc">{{ o.description }}</span>
                </button>
              </div>
              <!-- 自定义回答入口：选项的最下面，点击可输入内容 -->
              <div class="q-custom">
                <textarea
                  :value="questionAnswer().custom"
                  class="q-custom-input"
                  rows="2"
                  placeholder="自定义回答（如果没有想要的选项，在这里输入）"
                  @input="setQuestionCustom(($event.target as HTMLTextAreaElement).value)"
                ></textarea>
              </div>
            </template>
            <div class="question-actions">
              <button
                v-if="questionIdx > 0"
                type="button"
                class="btn"
                @click="questionIdx--"
              >上一个</button>
              <template v-if="(currentQuestionSession!.questions?.length ?? 0) > 1">
                <button
                  v-if="questionIdx < (currentQuestionSession!.questions?.length ?? 0) - 1"
                  type="button"
                  class="btn pri"
                  @click="questionIdx++"
                >下一个</button>
                <button
                  v-else
                  type="button"
                  class="btn pri"
                  :disabled="!canSubmitQuestions()"
                  @click="submitQuestions()"
                >提交</button>
              </template>
              <button
                v-else
                type="button"
                class="btn pri"
                :disabled="!canSubmitQuestions()"
                @click="submitQuestions()"
              >提交</button>
            </div>
          </div>
        </div>
      </div>
    </main>
  </div>

  <!-- 全局文件选择器（空态与 composer 共用） -->
  <input ref="fileInput" type="file" class="file-input" multiple @change="onPickFile" />

  <div class="bar">
    <span class="ok">● DSH Runtime {{ runtime.phase === 'ready' ? '已连接' : '连接中' }}</span>
    <span>{{ runtime.dshBaseUrl || '127.0.0.1' }}</span>
  </div>

  <!-- 个人资料编辑模态框 -->
  <div v-if="profileOpen" class="modal-mask" @click.self="closeProfile">
    <div class="modal">
      <div class="modal-head">
        <h3>个人资料</h3>
        <button class="modal-x" type="button" @click="closeProfile">✕</button>
      </div>
      <div class="profile-form">
        <div class="af-row">
          <label>头像（emoji 或图片 URL）</label>
          <input v-model="profileForm.avatar" placeholder="😀 / https://…" class="af-input" />
        </div>
        <div class="af-row">
          <label>昵称</label>
          <input v-model="profileForm.nickname" placeholder="你的昵称" class="af-input" />
        </div>
        <div class="af-row">
          <label>介绍</label>
          <textarea v-model="profileForm.bio" placeholder="一句话介绍自己" class="af-textarea" rows="2"></textarea>
        </div>
        <div v-if="profileError" class="af-error">{{ profileError }}</div>
        <div class="af-actions">
          <button class="btn pri" type="button" :disabled="profileBusy" @click="saveProfile">
            {{ profileBusy ? '保存中…' : '保存' }}
          </button>
          <button class="btn" type="button" @click="closeProfile">取消</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chrome { height: 36px; background: var(--bg-elev); border-bottom: 1px solid var(--border); display: flex; align-items: center; padding: 0 14px; gap: 8px; font-size: 12px; color: var(--muted); }
.shell { flex: 1; display: grid; grid-template-columns: 76px 292px 1fr; min-height: 0; height: 100%; }
.nav { background: var(--bg-sidebar); border-right: 1px solid var(--border); display: flex; flex-direction: column; align-items: center; padding: 12px 0; gap: 4px; }
.brand { width: 60px; height: 40px; border-radius: 12px; background: var(--brand-grad); display: grid; place-items: center; font-weight: 800; font-size: 14px; color: var(--brand-text); letter-spacing: .02em; margin-bottom: 14px; }
.nb { width: 56px; padding: 8px 0 6px; border: 0; background: 0; color: var(--muted); border-radius: 10px; cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: 4px; font-size: 10px; position: relative; }
.nb:hover { background: rgba(255,255,255,.04); color: var(--text); }
.nb.on { background: var(--soft); color: var(--accent); }
.nb .ico { font-size: 17px; }
.badge { position: absolute; top: 4px; right: 8px; min-width: 14px; height: 14px; padding: 0 4px; border-radius: 99px; background: var(--rose); color: #fff; font-size: 9px; line-height: 14px; }
.spacer { flex: 1; }
.user-wrap { position: relative; }
.uav { width: 40px; height: 40px; border-radius: 50%; border: 2px solid var(--border); background: linear-gradient(145deg,#1a2e38,#2a4a58); color: var(--human); font-weight: 700; cursor: pointer; }
.umenu { display: none; position: absolute; left: 52px; bottom: 0; width: 228px; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 12px; padding: 8px; z-index: 40; }
.umenu.show { display: block; }
.umenu .card { padding: 10px; border-bottom: 1px solid var(--border); margin-bottom: 6px; }
.umenu .n { font-weight: 650; font-size: 13px; }
.umenu .e { font-size: 11px; color: var(--muted); margin-top: 2px; }
.umenu button { width: 100%; text-align: left; border: 0; background: 0; color: var(--text); padding: 8px 10px; border-radius: 8px; cursor: pointer; font-size: 13px; }
.umenu button:hover { background: rgba(255,255,255,.05); }
.umenu .danger { color: var(--rose); }

.list { background: var(--bg-list); border-right: 1px solid var(--border); display: flex; flex-direction: column; min-height: 0; }
.lh { padding: 14px 14px 10px; border-bottom: 1px solid var(--border); }
.lh h2 { font-size: 13px; font-weight: 600; color: var(--muted); letter-spacing: .06em; text-transform: uppercase; margin-bottom: 10px; }
.newbtn { width: 100%; border: 1px dashed #2c3340; background: transparent; color: var(--accent); padding: 8px; border-radius: 8px; cursor: pointer; font-size: 13px; margin-bottom: 8px; }
.newbtn:hover { background: var(--soft); }
.search { width: 100%; background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; color: var(--text); font-size: 13px; outline: 0; }
.scroll { flex: 1; overflow: auto; padding: 8px; }
.item { position: relative; display: flex; gap: 10px; padding: 10px 26px 10px 10px; border-radius: 10px; cursor: pointer; border: 1px solid transparent; }
.item:hover { background: rgba(255,255,255,.03); }
.item.on { background: var(--soft); border-color: rgba(108,140,255,.25); }
.item-more { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); width: 22px; height: 22px; border: 0; border-radius: 6px; background: transparent; color: var(--muted); font-size: 16px; line-height: 1; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
.item-more:hover { background: var(--soft); color: var(--text); }
.item-menu { position: absolute; right: 4px; top: calc(100% - 8px); background: var(--bg-elev); border: 1px solid var(--border); border-radius: 10px; padding: 4px; z-index: 30; display: flex; flex-direction: column; min-width: 108px; box-shadow: 0 8px 24px rgba(0,0,0,.4); }
.item-menu button { border: 0; background: transparent; color: var(--text); text-align: left; padding: 7px 10px; border-radius: 6px; cursor: pointer; font-size: 13px; }
.item-menu button:hover { background: var(--soft); }
.itit.pinned::before { content: "📌 "; font-size: 11px; }
.rename-input { flex: 1; min-width: 0; background: var(--bg); border: 1px solid var(--accent); border-radius: 6px; color: var(--text); font: inherit; font-size: 13px; padding: 2px 6px; outline: 0; }
.aw { position: relative; flex-shrink: 0; }
.av { width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; font-size: 13px; font-weight: 700; }
.av.ch { background: #1e2a44; color: var(--accent); }
.av.ag { background: #2a2240; color: var(--agent); }
.st { position: absolute; right: -2px; bottom: -2px; width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--bg-list); }
.st.idle { background: var(--green); } .st.wait { background: var(--amber); } .st.fail { background: var(--rose); }
/* 运行中：绿色转圈动效（思考中效果） */
.st.run { background: var(--green); animation: runPulse 1s ease-in-out infinite; }
@keyframes runPulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: .25; transform: scale(.7); } }
.ib { min-width: 0; flex: 1; }
.it { display: flex; justify-content: space-between; gap: 8px; }
.itit { font-size: 13.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.itm { font-size: 11px; color: var(--dim); }
.isub { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
.isub.run { color: var(--green); }
.isub.approval { color: var(--amber); }
.isub.question { color: var(--accent); }
.isub.error { color: var(--rose); }
.chip { display: inline-flex; font-size: 10px; padding: 1px 6px; border-radius: 4px; margin-top: 6px; }
.chip.wait { color: var(--amber); background: rgba(245,185,66,.12); }
.chip.fail { color: var(--rose); background: rgba(240,113,120,.12); }
.chip.run { color: var(--green); background: rgba(61,214,140,.1); }

.main { background: var(--bg); display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.top { min-height: 52px; border-bottom: 1px solid var(--border); display: flex; align-items: center; padding: 0 18px; gap: 12px; }
.tt { font-size: 15px; font-weight: 650; display: flex; align-items: center; gap: 8px; }
.hash { color: var(--accent); }
.pills { display: flex; gap: 6px; flex-wrap: wrap; }
.pill { font-size: 11px; padding: 3px 8px; border-radius: 99px; background: rgba(255,255,255,.05); color: var(--muted); display: flex; align-items: center; gap: 5px; }
.pill .s { width: 6px; height: 6px; border-radius: 50%; }
.agp { color: var(--agent); }
.tabs { margin-left: auto; display: flex; background: var(--bg-elev); border-radius: 8px; padding: 3px; border: 1px solid var(--border); }
.tabs.hide { visibility: hidden; }
.tab { border: 0; background: 0; color: var(--muted); font-size: 12.5px; padding: 6px 14px; border-radius: 6px; cursor: pointer; }
.tab.on { background: var(--soft); color: var(--accent); }
.banner { display: none; align-items: center; gap: 10px; padding: 8px 18px; font-size: 12.5px; color: var(--amber); background: rgba(245,185,66,.1); border-bottom: 1px solid rgba(245,185,66,.25); }
.banner.show { display: flex; }
.banner.fail { background: rgba(240,113,120,.1); border-color: rgba(240,113,120,.25); color: var(--rose); }
.banner button { margin-left: auto; border: 1px solid currentColor; background: 0; color: inherit; padding: 4px 10px; border-radius: 6px; cursor: pointer; }

.content { flex: 1; overflow: auto; padding: 20px 24px; }
.home { height: 100%; display: flex; align-items: center; justify-content: center; }
.home-inner { width: min(720px, 100%); text-align: center; padding-bottom: 40px; }
.greet { font-size: 28px; font-weight: 700; letter-spacing: -.02em; margin-bottom: 28px; }
.box { position: relative; text-align: left; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 18px; padding: 8px 8px 10px; box-shadow: 0 10px 40px rgba(0,0,0,.25); }
.proj { font-size: 13px; color: var(--muted); padding: 8px 12px 4px; }
.proj-btn { border: 0; background: transparent; color: var(--muted); font-size: 13px; padding: 0; cursor: pointer; }
.proj-btn:hover { color: var(--text); }
.home-ta { width: 100%; min-height: 72px; resize: none; border: 0; outline: 0; background: transparent; color: var(--text); font: inherit; font-size: 15px; padding: 8px 12px; }
.box-bar { display: flex; align-items: center; gap: 8px; padding: 4px 8px 2px; }
.mini { border: 1px solid var(--border); background: var(--bg); color: var(--muted); border-radius: 99px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
.plus-mini { line-height: 1; }
.mini-select {
  /* 对照 docs/index.html 的 .mini 胶囊：透明背景 + 描边 + muted 文字 + 99px 圆角，
     appearance:none 去掉原生玻璃外观。 */
  border: 1px solid var(--border);
  background: transparent;
  color: var(--muted);
  border-radius: 99px;
  padding: 5px 10px;
  font-size: 12px;
  outline: 0;
  appearance: none;
  -webkit-appearance: none;
  max-width: 160px;
  cursor: pointer;
}
.mini-select:hover { color: var(--text); border-color: var(--accent); }
.send-round { margin-left: auto; width: 36px; height: 36px; border: 0; border-radius: 10px; background: #3a4150; color: #fff; cursor: pointer; font-size: 16px; display: inline-flex; align-items: center; justify-content: center; }
.send-round.on { background: var(--accent); }
.send-round .stop-spin { width: 14px; height: 14px; border: 2px solid rgba(255,255,255,.4); border-top-color: #fff; border-radius: 50%; display: inline-block; animation: spin .8s linear infinite; }
.sugs { display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; margin-top: 18px; }
.sug { border: 1px solid var(--border); background: var(--bg-elev); color: var(--muted); border-radius: 99px; padding: 8px 14px; font-size: 13px; cursor: pointer; }
.sug:hover { color: var(--text); border-color: #3a4252; }

.board { display: grid; grid-template-columns: repeat(4, minmax(160px,1fr)); gap: 12px; }
.col { background: var(--bg-elev); border: 1px solid var(--border); border-radius: 10px; min-height: 240px; }
.col h3 { padding: 10px 12px; font-size: 12px; color: var(--muted); border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; }
.kc { margin: 8px; padding: 10px; background: var(--bg); border: 1px solid var(--border); border-radius: 8px; font-size: 13px; }
.kc .w { margin-top: 8px; font-size: 11px; color: var(--dim); }
.kc .w.h { color: var(--human); }
.kc-actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
.kc-btn { border: 0; background: rgba(255,255,255,.05); color: var(--muted); font-size: 10px; padding: 3px 6px; border-radius: 4px; cursor: pointer; }
.kc-btn:hover { background: rgba(255,255,255,.1); color: var(--text); }
.kc-btn.danger { color: var(--rose); }
.kc-assign { border: 0; background: rgba(255,255,255,.05); color: var(--muted); font-size: 10px; padding: 3px 4px; border-radius: 4px; cursor: pointer; max-width: 72px; }
.board-page { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.board-add-row { display: flex; gap: 6px; align-items: center; flex: 1; }
.ch-assign-select { background: var(--field-bg); border: 1px solid var(--ctrl-border); border-radius: 8px; color: var(--text); font-size: 12px; padding: 8px 6px; outline: 0; max-width: 110px; }
.ch-at-menu { position: absolute; left: 0; right: 0; bottom: calc(100% + 4px); background: var(--bg-elev); border: 1px solid var(--border); border-radius: 10px; padding: 4px; z-index: 30; max-height: 180px; overflow-y: auto; box-shadow: 0 6px 24px var(--panel-shadow); }
.ch-at-item { display: flex; gap: 6px; align-items: baseline; width: 100%; text-align: left; border: 0; background: 0; color: var(--text); padding: 7px 10px; border-radius: 7px; cursor: pointer; font-size: 13px; }
.ch-at-item:hover { background: var(--soft); }
.ch-at-desc { font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.agent-page { display: block; }
.agent-head { display: flex; gap: 16px; align-items: flex-start; padding-bottom: 16px; border-bottom: 1px solid var(--border); margin-bottom: 16px; }
.bigav { width: 64px; height: 64px; border-radius: 16px; background: #2a2240; color: var(--agent); display: grid; place-items: center; font-size: 24px; font-weight: 700; position: relative; }
.ah { flex: 1; }
.ah h1 { font-size: 22px; margin-bottom: 4px; }
.role { color: var(--agent); font-size: 13px; margin-bottom: 8px; }
.desc { color: var(--muted); font-size: 14px; line-height: 1.55; }
.meta-row { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.actions { display: flex; gap: 8px; }
.btn { border: 1px solid var(--border); background: var(--bg-elev); color: var(--text); padding: 8px 12px; border-radius: 8px; cursor: pointer; font-size: 13px; }
.btn.pri { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
.btn.danger { color: var(--rose); }
.sec-title { font-size: 13px; color: var(--muted); margin: 8px 0 10px; font-weight: 600; }
.task { display: flex; justify-content: space-between; align-items: center; padding: 12px; border: 1px solid var(--border); border-radius: 10px; margin-bottom: 8px; background: var(--bg-elev); }

/* —— Agent 管理页：新建/编辑表单 + 详情扩展 —— */
.agent-form { display: flex; flex-direction: column; gap: 12px; max-width: 560px; }
.af-row { display: flex; flex-direction: column; gap: 6px; }
.af-row label { font-size: 12px; color: var(--muted); font-weight: 600; }
.af-input, .af-textarea {
  background: var(--field-bg); border: 1px solid var(--ctrl-border); border-radius: 8px;
  color: var(--text); font: inherit; font-size: 13px; padding: 8px 10px; outline: 0;
}
.af-input:focus, .af-textarea:focus { border-color: var(--accent); }
.af-textarea { resize: vertical; line-height: 1.5; }
.af-error { color: var(--rose); font-size: 13px; }
.af-actions { display: flex; gap: 8px; margin-top: 4px; }
.af-section { margin-bottom: 16px; }
.af-prompt-text { white-space: pre-wrap; color: var(--text); font-size: 13px; line-height: 1.6; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 10px; padding: 12px; }
.af-meta { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12px; color: var(--muted); }
.agent-empty { color: var(--muted); font-size: 14px; padding: 24px 0; }
.btn:disabled { opacity: .5; cursor: not-allowed; }
.btn.small { padding: 4px 8px; font-size: 11px; }

/* —— 频道视图 —— */
.channel-page { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.ch-head { display: flex; justify-content: space-between; align-items: flex-start; padding-bottom: 12px; border-bottom: 1px solid var(--border); margin-bottom: 12px; }
.ch-info h1 { font-size: 20px; }
.ch-desc { color: var(--muted); font-size: 13px; margin-top: 4px; }
.ch-actions { display: flex; gap: 8px; }
.ch-members-panel { background: var(--bg-elev); border: 1px solid var(--border); border-radius: 12px; padding: 12px; margin-bottom: 12px; }
.ch-members-list { margin-bottom: 12px; }
.ch-member-row { display: flex; align-items: center; gap: 8px; padding: 6px 0; font-size: 13px; }
.ch-member-type { font-size: 16px; }
.ch-add-agent { }
.ch-avail-agents { display: flex; flex-wrap: wrap; gap: 6px; }
.ch-agent-pick { display: flex; flex-direction: column; gap: 2px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; cursor: pointer; background: var(--bg); }
.ch-agent-pick:hover { border-color: var(--accent); background: var(--soft); }
.ch-agent-name { font-size: 13px; font-weight: 600; }
.ch-agent-desc { font-size: 11px; color: var(--muted); }
.ch-msgs { flex: 1; overflow-y: auto; padding: 8px 0; }
.ch-empty { color: var(--muted); font-size: 13px; text-align: center; padding: 24px; }
.ch-composer { border-top: 1px solid var(--border); padding: 10px 0; }
.ch-input-wrap { display: flex; gap: 8px; align-items: center; }
.ch-input { flex: 1; background: var(--field-bg); border: 1px solid var(--ctrl-border); border-radius: 10px; color: var(--text); font: inherit; font-size: 13px; padding: 10px 14px; outline: 0; }
.ch-input:focus { border-color: var(--accent); }

.knowledge { color: var(--muted); font-size: 14px; line-height: 1.6; }
.knowledge .k-title { color: var(--text); margin-bottom: 10px; }

.chat { display: flex; flex-direction: column; }

/* —— Agent 回复中的“正在思考中…”动效 —— */
.thinking { display: inline-flex; align-items: center; gap: 4px; color: var(--muted); font-size: 12px; min-height: 16px; margin-bottom: 4px; }
.thinking em { font-style: normal; }
.thinking .dot { width: 5px; height: 5px; border-radius: 50%; background: var(--accent); animation: thinkDot 1.2s infinite ease-in-out; }
.thinking .dot:nth-child(2) { animation-delay: .2s; }
.thinking .dot:nth-child(3) { animation-delay: .4s; }
@keyframes thinkDot { 0%, 80%, 100% { opacity: .25; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }

/* —— Agent 过程步骤条（proc chips：工具/命令/压缩/重试，等待期可见） —— */
.proc-steps {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 8px 0 4px;
  padding-left: 44px; /* 与头像列对齐（.ma 宽度 + 间距） */
}
.proc-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--muted);
  background: var(--ctrl-bg, rgba(255,255,255,.05));
  border: 1px solid var(--ctrl-border, rgba(255,255,255,.08));
  border-radius: 5px;
  padding: 2px 8px;
}
.proc-chip .pc-ic { font-size: 11px; line-height: 1; }
.proc-chip .pc-label { white-space: nowrap; }
.proc-chip .pc-note { color: var(--amber, #f5b942); }
.proc-chip .pc-spin {
  width: 9px; height: 9px;
  border: 2px solid rgba(108,140,255,.35);
  border-top-color: var(--accent, #6c8cff);
  border-radius: 50%;
  display: inline-block;
  animation: spin .8s linear infinite;
}
.proc-chip .pc-ok { color: var(--green, #3dd68c); }
.proc-chip .pc-err { color: var(--rose, #f07190); }
.proc-chip.running { color: var(--accent, #6c8cff); }
.proc-chip.done { color: var(--muted); }
.proc-chip.fail { color: var(--rose, #f07190); }
.proc-chip.info { color: var(--amber, #f5b942); }
@media (prefers-reduced-motion: reduce) {
  .proc-chip .pc-spin { animation: none; }
}

/* —— 子任务（subagent）区块：父会话派生的子 Agent 一览 —— */
.subagent-card {
  margin: 8px 0 4px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-elev);
  margin-left: 44px; /* 与消息内容对齐 */
}
.subagent-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}
.subagent-title { font-size: 12px; font-weight: 600; color: var(--text); }
.subagent-count {
  font-size: 11px;
  color: var(--muted);
  background: var(--ctrl-bg, rgba(255,255,255,.05));
  border: 1px solid var(--ctrl-border, rgba(255,255,255,.08));
  border-radius: 5px;
  padding: 0 6px;
}
.subagent-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 6px;
  font-size: 12px;
  color: var(--text);
}
.subagent-row + .subagent-row { border-top: 1px solid var(--border); }
.sa-st { display: inline-flex; width: 14px; justify-content: center; }
.sa-st.run { color: var(--green, #3dd68c); }
.sa-st.idle { color: var(--muted); }
.sa-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-mode { font-size: 10px; color: var(--muted); }
.sa-caret { font-size: 10px; color: var(--muted); }
.subagent-row.active { background: var(--ctrl-bg, rgba(255,255,255,.04)); }
.subagent-row { cursor: pointer; user-select: none; }
.subagent-row:hover { background: var(--ctrl-bg, rgba(255,255,255,.04)); }

/* —— 子任务展开轨迹：思考 / 工具调用 / 文本输出 —— */
.subagent-trajectory {
  padding: 4px 6px 8px 22px;
  border-top: 1px solid var(--border);
}
.traj-loading, .traj-empty { font-size: 11px; color: var(--muted); padding: 4px 0; }
.traj-block {
  font-size: 12px;
  color: var(--text);
  padding: 5px 0;
}
.traj-block + .traj-block { border-top: 1px dashed var(--border); }
.traj-head {
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  margin-bottom: 2px;
}
.traj-block.reasoning .traj-head { color: var(--accent, #6c8cff); }
.traj-block.tool .traj-head { color: var(--green, #3dd68c); }
.traj-block.text .traj-head { color: var(--muted); }
.traj-body { color: var(--text); line-height: 1.5; }

/* —— Agent 待办清单 · 输入框上方折叠卡片 —— */
.todo-card { margin: 0 0 10px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-elev); overflow: hidden; }
.todo-toggle { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; border: 0; background: transparent; color: var(--text); padding: 8px 12px; cursor: pointer; font: inherit; font-size: 13px; }
.todo-toggle:hover { background: rgba(255,255,255,.03); }
.todo-summary { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-weight: 600; }
.cnt { font-weight: 600; }
.cnt.done { color: var(--green); }
.cnt.run { color: var(--accent); }
.cnt.wait { color: var(--muted); }
.todo-caret { color: var(--muted); font-size: 11px; }
.todo-list { border-top: 1px solid var(--border); padding: 6px 12px 8px; }
.todo-item { display: flex; align-items: flex-start; gap: 8px; padding: 4px 0; color: var(--text); font-size: 13px; }
.todo-item .st { width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; margin-top: 1px; border-radius: 50%; font-size: 12px; line-height: 1; position: static; border: 0; }
.todo-item .st.done { color: #0f1115; background: var(--green); font-weight: 800; }
.todo-item .st.run { color: transparent; }
.todo-item .st.wait { color: var(--accent); }
.todo-item .st .spin { width: 13px; height: 13px; border: 2px solid rgba(108,140,255,.35); border-top-color: var(--accent); border-radius: 50%; display: inline-block; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.todo-item .st .dash { width: 13px; height: 13px; border: 2px dashed var(--accent); border-radius: 50%; display: inline-block; }
.todo-item .txt { line-height: 1.4; }
.todo-item.completed .txt { color: var(--muted); text-decoration: line-through; }
.todo-item.in_progress .txt { color: var(--text); }

/* 权限审批覆盖层：铺满底部输入框，阻止输入；不影响切换会话/页面 */
.approval-overlay { position: absolute; top: 0; left: 0; right: 0; bottom: 0; z-index: 30; background: rgba(20,22,28,.94); border: 1px solid var(--border); border-radius: 18px; padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; box-sizing: border-box; overflow-y: auto; }
/* 审批时把输入框撑高，避免“拒绝/允许一次”按钮被底部遮挡 */
.composer .box:has(> .approval-overlay) { min-height: 190px; }
.composer .box:has(> .approval-overlay) .cta-editor { min-height: 120px; }
.approval-overlay-title { font-size: 13px; font-weight: 700; color: var(--amber); }
.approval-overlay-row { border-top: 1px solid var(--border); padding-top: 8px; display: flex; flex-direction: column; gap: 6px; }
.approval-overlay-desc { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.approval-overlay-desc strong { color: var(--accent); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.approval-overlay-reason { color: var(--muted); font-size: 12px; word-break: break-word; max-height: 52px; overflow: auto; }
.approval-overlay-actions { display: flex; gap: 8px; justify-content: flex-end; }
/* 用户决策窗口 */
/* 用户决策窗口：独立浮层，覆盖底部输入框(main)区域；不限制高度到输入框容器，内容多时向上展开完整展示 */
.question-overlay { position: fixed; left: 368px; right: 0; bottom: 0; z-index: 60; background: var(--bg-elev); border: 1px solid var(--border); border-top-left-radius: 16px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; box-sizing: border-box; max-height: calc(100vh - 24px); overflow-y: auto; box-shadow: 0 -8px 30px rgba(0,0,0,.35); }
.question-header { display: flex; align-items: center; justify-content: space-between; }
.question-title { font-size: 13px; font-weight: 700; color: var(--accent); }
.question-progress { font-size: 11px; color: var(--muted); }
.question-text { font-size: 14px; color: var(--text); line-height: 1.5; word-break: break-word; }
.question-detail { display: block; font-size: 12px; color: var(--muted); margin-top: 4px; }
.question-options { display: flex; flex-direction: column; gap: 6px; }
.q-option { display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg); color: var(--text); cursor: pointer; text-align: left; }
.q-option:hover { border-color: #3a4252; }
.q-option.on { border-color: var(--accent); background: var(--soft); }
.q-check { width: 16px; height: 16px; flex-shrink: 0; border: 1px solid var(--border); border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; color: var(--accent); font-weight: 700; font-size: 11px; margin-top: 1px; }
.q-option.on .q-check { border-color: var(--accent); }
.q-label { font-size: 13px; line-height: 1.4; }
.q-desc { display: block; font-size: 11px; color: var(--muted); margin-top: 2px; }
.q-custom { margin-top: 2px; }
.q-custom-input { width: 100%; box-sizing: border-box; background: var(--bg); border: 1px dashed var(--border); border-radius: 10px; color: var(--text); font: inherit; font-size: 13px; padding: 8px 10px; resize: vertical; outline: none; }
.q-custom-input:focus { border-color: var(--accent); }
.question-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: auto; }
.question-actions .btn:disabled { opacity: .5; cursor: not-allowed; }
.msg { display: flex; gap: 12px; margin-bottom: 16px; max-width: 78%; }
.msg.human { margin-left: auto; flex-direction: row-reverse; }
.msg .ma { width: 32px; height: 32px; border-radius: 8px; display: grid; place-items: center; font-size: 12px; font-weight: 700; flex-shrink: 0; }
.msg.human .ma { background: #1a2e38; color: var(--human); }
.msg.agent .ma { background: #2a2240; color: var(--agent); }
.msg.flock .ma { background: linear-gradient(145deg,#6c8cff,#a78bfa); color: #fff; font-size: 9px; }
.msg.system { max-width: 100%; }
.msg.system .ma { background: #2a2e38; color: var(--muted); }
.meta { font-size: 12px; color: var(--muted); margin-bottom: 4px; }
.msg.human .meta { text-align: right; }
.meta strong { color: var(--text); }
.bub { font-size: 14px; line-height: 1.55; }
.msg.human .bub { background: var(--soft); padding: 10px 12px; border-radius: 12px 12px 4px 12px; }
.genui { margin-top: 10px; padding: 12px; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 10px; max-width: 420px; }
.genui p { font-size: 13px; color: var(--muted); margin-bottom: 10px; }
.ga { display: flex; gap: 8px; }
.ga button { flex: 1; padding: 8px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); color: var(--text); cursor: pointer; font-size: 13px; }
.ga .pri { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }

.composer { border-top: 1px solid var(--border); padding: 12px 18px 16px; }
.composer .box { width: 100%; box-sizing: border-box; }
.tools { display: flex; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.tchip { font-size: 12px; padding: 4px 10px; border-radius: 99px; border: 1px solid var(--border); background: var(--bg-elev); color: var(--muted); }
.row { display: flex; gap: 10px; align-items: flex-end; }
.composer-wrap { flex: 1; position: relative; display: flex; gap: 10px; align-items: flex-end; }
.cmd-menu { position: absolute; bottom: calc(100% + 6px); left: 0; right: 0; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 12px; padding: 6px; display: flex; flex-direction: column; gap: 2px; max-height: 240px; overflow: auto; z-index: 20; }
.home-menu { position: absolute; bottom: calc(100% + 6px); left: 12px; right: 12px; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 12px; padding: 6px; display: flex; flex-direction: column; gap: 2px; max-height: 240px; overflow: auto; z-index: 20; }
.cmd-item { display: flex; align-items: baseline; gap: 8px; width: 100%; text-align: left; background: transparent; border: 0; border-radius: 8px; padding: 7px 10px; cursor: pointer; color: var(--text); }
.cmd-item:hover { background: var(--soft); }
.menu-group-title { font-size: 11px; color: var(--dim); font-weight: 600; padding: 6px 10px 2px; }
.ref-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 8px 6px; }
.ref-chip {
  display: inline-flex; align-items: center; gap: 5px;
  background: rgba(108, 140, 255, 0.15); color: #9db4ff;
  border: 1px solid rgba(108, 140, 255, 0.4); border-radius: 99px;
  padding: 3px 9px; font-size: 12px;
}
.ref-chip .ref-dot { color: #6c8cff; font-weight: 700; }
.ref-chip .ref-del { border: 0; background: transparent; color: inherit; cursor: pointer; padding: 0 0 0 4px; line-height: 1; }
.cmd-name { color: var(--accent); font-weight: 600; font-size: 13px; }
.cmd-desc { color: var(--muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cta { flex: 1; min-height: 44px; resize: none; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; color: var(--text); font: inherit; font-size: 14px; outline: 0; }
.cta-editor {
  min-height: 88px; background: var(--bg-elev); border: 1px solid var(--border);
  border-radius: 12px; padding: 12px 14px; color: var(--text); font: inherit; font-size: 14px;
  outline: 0; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere;
}
.cta-editor:empty::before { content: attr(data-placeholder); color: var(--muted); pointer-events: none; }
:deep(.tok) { color: #6c8cff; font-weight: 600; }

/* composer 的输入框用 .box 包裹后，内部 textarea 与空态 home-ta 一致：无边框透明、撑满宽度 */
.composer .box .cta { border: 0; background: transparent; width: 100%; box-sizing: border-box; }
.box .cta-editor { border: 0; background: transparent; width: 100%; box-sizing: border-box; }
.go { height: 44px; padding: 0 18px; border: 0; border-radius: 12px; background: var(--accent); color: #fff; font-weight: 600; cursor: pointer; }
.plus { width: 44px; height: 44px; border: 1px solid var(--border); background: var(--bg-elev); color: var(--muted); border-radius: 12px; font-size: 18px; cursor: pointer; flex-shrink: 0; }
.file-input { display: none; }
.attach-bar { display: flex; flex-wrap: wrap; gap: 6px; padding: 6px 8px 2px; }
/* 固定输入框高度：home/composer 统一高度，添加附件也保持相同高度（附件条在框内不撑高） */
.composer .box, .home .box { display: flex; flex-direction: column; height: 176px; }
.composer .box .cta-editor, .home .box .cta-editor { flex: 1; min-height: 0; overflow-y: auto; }
.composer .box .attach-bar, .home .box .attach-bar { flex-shrink: 0; max-height: 52px; overflow-y: auto; }
/* 空态首页：proj-btn 与提示文案(cta-editor)左对齐——框内左边距8px + 输入框左内边距14px = 22px */
.home .box .proj-btn { align-self: flex-start; text-align: left; margin-left: 14px; }
.attach-token { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; background: rgba(108,140,255,.16); color: #9db4ff; border: 1px solid rgba(108,140,255,.35); border-radius: 14px; padding: 3px 10px; font-size: 12.5px; white-space: nowrap; }
.attach-name { overflow: hidden; text-overflow: ellipsis; }
.attach-del { border: 0; background: transparent; color: #9db4ff; cursor: pointer; font-size: 14px; line-height: 1; padding: 0; opacity: .7; }
.attach-del:hover { opacity: 1; color: var(--rose); }

.bar { height: 28px; border-top: 1px solid var(--border); background: var(--bg-elev); display: flex; align-items: center; padding: 0 14px; font-size: 11px; color: var(--dim); gap: 12px; }
.ok { color: var(--green); }

/* —— 模态框（个人资料） —— */
.modal-mask { position: fixed; inset: 0; background: rgba(0,0,0,.5); display: grid; place-items: center; z-index: 100; }
.modal { background: var(--bg-elev); border: 1px solid var(--border); border-radius: 16px; padding: 24px; min-width: 380px; max-width: 480px; box-shadow: 0 8px 40px var(--panel-shadow); }
.modal-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
.modal-head h3 { font-size: 18px; }
.modal-x { border: 0; background: 0; color: var(--muted); font-size: 20px; cursor: pointer; padding: 4px; }
.modal-x:hover { color: var(--text); }
.profile-form { display: flex; flex-direction: column; gap: 12px; }
</style>
