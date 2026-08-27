<script setup lang="ts">
import { ref, computed } from "vue";
import { views, type NavMode, type ListItem } from "./data";
import { useRuntimeStatus, openLogDir, quitApp } from "../runtime";

const runtime = useRuntimeStatus();

const mode = ref<NavMode>("inbox");
const inboxStarted = ref(false);
const homeInput = ref("");
const composerInput = ref("");
const userMenuOpen = ref(false);
const sessionTitle = ref("");
const sessionMessages = ref("");

const current = computed(() => views[mode.value]);

const titleName = computed(() => {
  if (mode.value === "inbox" && !inboxStarted.value) return "Flock";
  return sessionTitle.value || current.value.name;
});

function switchMode(m: NavMode) {
  mode.value = m;
  sessionTitle.value = "";
  sessionMessages.value = "";
}

function listItemClass(item: ListItem): string {
  if (mode.value === "inbox" && inboxStarted.value && item.title === sessionTitle.value) return "item on";
  if (item.active && mode.value !== "inbox") return "item on";
  return "item";
}

function letter(item: ListItem): string {
  if (item.kind === "flock") return "FL";
  if (item.kind === "channel") return "#";
  return item.title.slice(0, 1);
}

function startInbox(text?: string) {
  const q =
    text ||
    homeInput.value.trim() ||
    "帮我润色这段招聘 JD，短一点。";
  inboxStarted.value = true;
  sessionTitle.value = q.slice(0, 16);
  sessionMessages.value =
    `<div class="msg human"><div class="ma">你</div><div><div class="meta"><strong>你</strong> · 刚刚</div><div class="bub">${q}</div></div></div>` +
    `<div class="msg flock"><div class="ma">FL</div><div><div class="meta"><strong>Flock</strong> · 默认助手</div><div class="bub">好的，我先按更克制的语气改一版。需要的话可以转给 Nova 做固定写作同事。</div><div class="genui"><p>继续在对话里改，或交给专职 Agent。</p><div class="ga"><button type="button">继续改</button><button type="button" class="pri">转给 Nova</button></div></div></div></div>`;
  mode.value = "inbox";
  homeInput.value = "";
}

function openExistingInbox(item: ListItem) {
  inboxStarted.value = true;
  startInbox(item.title);
}

function sendMessage() {
  const t = composerInput.value.trim();
  if (!t) return;
  sessionMessages.value +=
    `<div class="msg human"><div class="ma">你</div><div><div class="meta"><strong>你</strong> · 刚刚</div><div class="bub">${t}</div></div></div>`;
  composerInput.value = "";
}

function newItem() {
  if (mode.value === "inbox") {
    inboxStarted.value = false;
    sessionTitle.value = "";
    sessionMessages.value = "";
    homeInput.value = "";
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
</script>

<template>
  <div class="shell">
    <!-- 左侧图标导航 -->
    <nav class="nav">
      <div class="brand">FL</div>
      <button
        v-for="m in (['inbox','dms','channels','boards','knowledge','agents'] as NavMode[])"
        :key="m"
        class="nb"
        :class="{ on: mode === m }"
        @click="switchMode(m)"
      >
        <span class="ico">{{ { inbox: '✦', dms: '✉', channels: '#', boards: '▣', knowledge: '☰', agents: '◎' }[m] }}</span>
        {{ { inbox: '对话', dms: '消息', channels: '频道', boards: '看板', knowledge: '知识', agents: 'Agents' }[m] }}
        <span v-if="m === 'dms'" class="badge">2</span>
      </button>
      <div class="spacer"></div>
      <div class="user-wrap">
        <button class="uav" type="button" @click.stop="userMenuOpen = !userMenuOpen">你</button>
        <div class="umenu" :class="{ show: userMenuOpen }" @click="userMenuOpen = false">
          <div class="card"><div class="n">你 · 5421</div><div class="e">you@flock.local · 本机</div></div>
          <button type="button">设置</button>
          <button type="button">个人资料</button>
          <button type="button" @click="openLogDir">打开日志目录</button>
          <button type="button" class="danger" @click="quitApp">退出 Flock</button>
        </div>
      </div>
    </nav>

    <!-- 中间列表 -->
    <aside class="list">
      <div class="lh">
        <h2>{{ current.title }}</h2>
        <button class="newbtn" type="button" @click="newItem">{{ current.newLabel }}</button>
        <input class="search" placeholder="搜索…" />
      </div>
      <div class="scroll">
        <div
          v-for="(item, i) in current.list"
          :key="i"
          :class="listItemClass(item)"
          class="item"
          @click="mode === 'inbox' ? openExistingInbox(item) : switchMode(mode)"
        >
          <div class="aw">
            <div class="av" :class="{ ch: item.kind === 'channel', ag: item.kind === 'agent', fl: item.kind === 'flock' }">
              {{ letter(item) }}
            </div>
            <span v-if="item.status" class="st" :class="item.status"></span>
          </div>
          <div class="ib">
            <div class="it"><span class="itit">{{ item.title }}</span><span class="itm">{{ item.time || '' }}</span></div>
            <div class="isub">{{ item.sub }}</div>
            <div v-if="item.task" class="chip" :class="item.task">{{ item.taskLabel }}</div>
          </div>
        </div>
      </div>
    </aside>

    <!-- 主区 -->
    <main class="main">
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
              <div class="proj">📁 选择项目 ▾</div>
              <textarea v-model="homeInput" class="home-ta" placeholder="向 Flock 提问，使用 @ 添加上下文，使用 / 选择命令或能力" @keydown.enter.prevent="startInbox()"></textarea>
              <div class="box-bar">
                <span class="mini">＋</span>
                <span class="mini">◎ 计划模式 ▾</span>
                <span class="mini" style="margin-left:auto">管理模型 ▾</span>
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
        <div v-else-if="current.showBoard" class="board show">
          <div class="col"><h3>待办 <span>2</span></h3><div class="kc">FAQ 内容整理<div class="w h">你 · 排队</div></div><div class="kc">收集竞品定价<div class="w">Atlas · 排队</div></div></div>
          <div class="col"><h3>进行中 <span>2</span></h3><div class="kc">首屏文案结构<div class="w">Nova · Running</div></div><div class="kc">落地页骨架<div class="w">Atlas · Failed</div></div></div>
          <div class="col"><h3>待审 <span>1</span></h3><div class="kc">旧版首屏对比<div class="w h">你 · Review</div></div></div>
          <div class="col"><h3>完成 <span>1</span></h3><div class="kc">项目频道建立<div class="w h">你 · Done</div></div></div>
        </div>

        <!-- Agent 页 -->
        <div v-else-if="current.showAgent" class="agent-page show">
          <div class="agent-head">
            <div class="bigav">N<span class="st wait" style="right:2px;bottom:2px;border-color:var(--bg)"></span></div>
            <div class="ah">
              <h1>Nova</h1>
              <div class="role">写作同事 · 结构 / 语气 / 文案</div>
              <div class="desc">负责把讨论收成可发表的结构与文案。默认不改事实，只改表达。适合频道里的「待审」环节。</div>
              <div class="meta-row">
                <span class="pill">模型 · DeepSeek-V4</span>
                <span class="pill agp">状态 · 等待你确认</span>
                <span class="pill">Skills · 写作 / 摘要</span>
              </div>
            </div>
            <div class="actions">
              <button class="btn pri" type="button">发起会话</button>
              <button class="btn" type="button">编辑</button>
              <button class="btn danger" type="button">删除</button>
            </div>
          </div>
          <div class="sec-title">进行中的任务</div>
          <div class="task"><div>首屏文案结构 · #官网改版</div><span class="chip wait">等待确认</span></div>
          <div class="task"><div>定价页对比文案</div><span class="chip run">Running</span></div>
        </div>

        <!-- 知识库视图 -->
        <div v-else-if="current.showKnowledge" class="knowledge">
          <p class="k-title"><strong>品牌与设计</strong></p>
          <p>品牌规范 v2.pdf</p>
          <p>竞品调研-摘要.md</p>
        </div>

        <!-- 对话视图（消息时间线） -->
        <div v-else class="chat" ref="chatEl">
          <div v-html="sessionMessages || current.messages"></div>
        </div>
      </div>

      <!-- 输入区 -->
      <div v-if="!current.showBoard && !current.showAgent && !current.showKnowledge" class="composer">
        <div class="tools">
          <span v-for="t in current.tools" :key="t" class="tchip">{{ t }}</span>
        </div>
        <div class="row">
          <textarea v-model="composerInput" class="cta" rows="2" :placeholder="current.placeholder" @keydown.enter.prevent="sendMessage"></textarea>
          <button class="go" type="button" @click="sendMessage">发送</button>
        </div>
      </div>
    </main>
  </div>

  <div class="bar">
    <span class="ok">● DSH Runtime {{ runtime.phase === 'ready' ? '已连接' : '连接中' }}</span>
    <span>{{ runtime.dshBaseUrl || '127.0.0.1' }}</span>
  </div>
</template>

<style scoped>
.chrome { height: 36px; background: var(--bg-elev); border-bottom: 1px solid var(--border); display: flex; align-items: center; padding: 0 14px; gap: 8px; font-size: 12px; color: var(--muted); }
.shell { flex: 1; display: grid; grid-template-columns: 76px 292px 1fr; min-height: 0; height: 100%; }
.nav { background: var(--bg-sidebar); border-right: 1px solid var(--border); display: flex; flex-direction: column; align-items: center; padding: 12px 0; gap: 4px; }
.brand { width: 44px; height: 44px; border-radius: 12px; background: linear-gradient(145deg,#6c8cff,#a78bfa); display: grid; place-items: center; font-weight: 800; font-size: 11px; margin-bottom: 14px; }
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
.item { display: flex; gap: 10px; padding: 10px; border-radius: 10px; cursor: pointer; border: 1px solid transparent; }
.item:hover { background: rgba(255,255,255,.03); }
.item.on { background: var(--soft); border-color: rgba(108,140,255,.25); }
.aw { position: relative; flex-shrink: 0; }
.av { width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; font-size: 13px; font-weight: 700; }
.av.ch { background: #1e2a44; color: var(--accent); }
.av.ag { background: #2a2240; color: var(--agent); }
.av.fl { background: linear-gradient(145deg,#6c8cff,#a78bfa); color: #fff; font-size: 10px; }
.st { position: absolute; right: -2px; bottom: -2px; width: 10px; height: 10px; border-radius: 50%; border: 2px solid var(--bg-list); }
.st.idle { background: var(--green); } .st.wait { background: var(--amber); } .st.fail { background: var(--rose); }
.ib { min-width: 0; flex: 1; }
.it { display: flex; justify-content: space-between; gap: 8px; }
.itit { font-size: 13.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.itm { font-size: 11px; color: var(--dim); }
.isub { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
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
.box { text-align: left; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 18px; padding: 8px 8px 10px; box-shadow: 0 10px 40px rgba(0,0,0,.25); }
.proj { font-size: 13px; color: var(--muted); padding: 8px 12px 4px; }
.home-ta { width: 100%; min-height: 72px; resize: none; border: 0; outline: 0; background: transparent; color: var(--text); font: inherit; font-size: 15px; padding: 8px 12px; }
.box-bar { display: flex; align-items: center; gap: 8px; padding: 4px 8px 2px; }
.mini { border: 1px solid var(--border); background: var(--bg); color: var(--muted); border-radius: 99px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
.send-round { margin-left: auto; width: 36px; height: 36px; border: 0; border-radius: 10px; background: #3a4150; color: #fff; cursor: pointer; font-size: 16px; }
.send-round.on { background: var(--accent); }
.sugs { display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; margin-top: 18px; }
.sug { border: 1px solid var(--border); background: var(--bg-elev); color: var(--muted); border-radius: 99px; padding: 8px 14px; font-size: 13px; cursor: pointer; }
.sug:hover { color: var(--text); border-color: #3a4252; }

.board { display: grid; grid-template-columns: repeat(4, minmax(160px,1fr)); gap: 12px; }
.col { background: var(--bg-elev); border: 1px solid var(--border); border-radius: 10px; min-height: 240px; }
.col h3 { padding: 10px 12px; font-size: 12px; color: var(--muted); border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; }
.kc { margin: 8px; padding: 10px; background: var(--bg); border: 1px solid var(--border); border-radius: 8px; font-size: 13px; }
.kc .w { margin-top: 8px; font-size: 11px; color: var(--dim); }
.kc .w.h { color: var(--human); }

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

.knowledge { color: var(--muted); font-size: 14px; line-height: 1.6; }
.knowledge .k-title { color: var(--text); margin-bottom: 10px; }

.chat { display: flex; flex-direction: column; }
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
.tools { display: flex; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.tchip { font-size: 12px; padding: 4px 10px; border-radius: 99px; border: 1px solid var(--border); background: var(--bg-elev); color: var(--muted); }
.row { display: flex; gap: 10px; align-items: flex-end; }
.cta { flex: 1; min-height: 44px; resize: none; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; color: var(--text); font: inherit; font-size: 14px; outline: 0; }
.go { height: 44px; padding: 0 18px; border: 0; border-radius: 12px; background: var(--accent); color: #fff; font-weight: 600; cursor: pointer; }

.bar { height: 28px; border-top: 1px solid var(--border); background: var(--bg-elev); display: flex; align-items: center; padding: 0 14px; font-size: 11px; color: var(--dim); gap: 12px; }
.ok { color: var(--green); }
</style>
