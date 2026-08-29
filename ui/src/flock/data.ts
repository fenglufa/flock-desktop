// Flock UI 的静态内容与 mock 数据（对应 docs/index.html 的 views 配置）。
// 阶段 B 先跑通 UI；后续阶段 B-2+ 用 Flock Server/DSH 的真实数据替换。

export type NavMode = "inbox" | "dms" | "channels" | "boards" | "knowledge" | "agents";

export interface ListItem {
  kind: "flock" | "agent" | "channel";
  title: string;
  sub: string;
  time?: string;
  status?: "idle" | "wait" | "fail" | "run";
  /** 状态提示语的颜色类别（运行中/等待审批/等待决策/失败）。 */
  subClass?: "run" | "approval" | "question" | "error";
  task?: string;
  taskLabel?: string;
  active?: boolean;
  /** conversation id（inbox 会话列表项），用于同名标题也能精确定位打开对应会话。 */
  convId?: string;
}

export interface ViewConfig {
  title: string;
  newLabel: string;
  prefix: string;
  name: string;
  pills: string;
  tabs: boolean;
  placeholder: string;
  tools: string[];
  home: boolean;
  banner: { type: "wait" | "fail"; text: string; action: string } | null;
  list: ListItem[];
  messages?: string; // 阶段 B 用静态 HTML 片段；后续替换为组件渲染
  showBoard?: boolean;
  showAgent?: boolean;
  showKnowledge?: boolean;
}

const listItem = (kind: ListItem["kind"], title: string, sub: string, extra: Partial<ListItem> = {}): ListItem => ({
  kind,
  title,
  sub,
  ...extra,
});

export const views: Record<NavMode, ViewConfig> = {
  inbox: {
    title: "最近对话",
    newLabel: "＋ 新建会话",
    prefix: "✦",
    name: "Flock",
    pills: '<span class="pill">默认助手</span>',
    tabs: false,
    placeholder: "继续提问…",
    tools: ["附加文件", "转给 Nova", "升级为频道"],
    home: true,
    banner: null,
    list: [
      listItem("flock", "润色这段招聘 JD", "Flock：已压到 180 字", { time: "昨天" }),
      listItem("flock", "这段报错是什么意思", "Flock：端口被占用", { time: "周一" }),
    ],
  },
  dms: {
    title: "消息",
    newLabel: "＋ 新的私信",
    prefix: "@",
    name: "Nova",
    pills: '<span class="pill agp"><span class="s" style="background:var(--amber)"></span>Nova · 等待你</span>',
    tabs: false,
    placeholder: "给 Nova 发消息或派活…",
    tools: ["@ Nova", "创建看板任务"],
    home: false,
    banner: { type: "wait", text: "Nova 等待确认 — 是否采用三档定价对比", action: "去确认" },
    list: [
      listItem("agent", "Nova", "等你确认三档定价对比", { time: "10:06", status: "wait", task: "wait", taskLabel: "等待确认", active: true }),
      listItem("agent", "Atlas", "骨架 Run 失败", { time: "10:04", status: "fail", task: "fail", taskLabel: "失败" }),
    ],
    messages: '<div class="msg agent"><div class="ma">N</div><div><div class="meta"><strong>Nova</strong> · 主动消息 · 10:06</div><div class="bub">首屏文案结构草稿好了。要写进看板待审吗？</div><div class="genui"><p>任务状态：等待确认</p><div class="ga"><button type="button" class="pri">采用并入待审</button><button type="button">只要两档</button></div></div></div></div>',
  },
  channels: {
    title: "频道",
    newLabel: "＋ 新建频道",
    prefix: "#",
    name: "官网改版",
    pills: '<span class="pill"><span class="s" style="background:var(--green)"></span>你</span><span class="pill agp"><span class="s" style="background:var(--amber)"></span>Nova</span><span class="pill agp"><span class="s" style="background:var(--rose)"></span>Atlas</span>',
    tabs: true,
    placeholder: "写消息或派任务…",
    tools: ["@ 成员", "附加文件", "□ 同时创建看板任务"],
    home: false,
    banner: { type: "fail", text: "SYSTEM · Atlas「落地页骨架」失败", action: "重试" },
    list: [
      listItem("channel", "官网改版", "Atlas 任务失败", { time: "10:04", active: true }),
      listItem("channel", "Q3 内容日历", "下周选题先定 5 条", { time: "昨天" }),
    ],
    messages: '<div class="msg human"><div class="ma">你</div><div><div class="meta"><strong>你</strong> · 10:02</div><div class="bub">这周要把官网首屏和定价页改完。Nova 出文案，Atlas 跟骨架。</div></div></div><div class="msg system"><div class="ma">S</div><div><div class="meta"><strong>系统</strong></div><div class="bub" style="color:var(--muted)">任务已指派 · Nova Running · Atlas Failed</div></div></div>',
  },
  boards: {
    title: "看板",
    newLabel: "＋ 新建看板",
    prefix: "▣",
    name: "官网改版",
    pills: '<span class="pill">任务状态在卡片上</span>',
    tabs: true,
    placeholder: "添加任务…",
    tools: ["指派成员"],
    home: false,
    banner: null,
    showBoard: true,
    list: [
      listItem("channel", "官网改版", "6 个任务", { active: true }),
      listItem("channel", "内容日历", "3 个任务"),
    ],
  },
  knowledge: {
    title: "知识库",
    newLabel: "＋ 新建目录 / 文档",
    prefix: "☰",
    name: "品牌与设计",
    pills: '<span class="pill">可注入频道上下文</span>',
    tabs: false,
    placeholder: "问知识库…",
    tools: ["上传"],
    home: false,
    banner: null,
    showKnowledge: true,
    list: [
      listItem("channel", "品牌与设计", "12 个文档", { active: true }),
      listItem("channel", "产品规格", "5 个文档"),
    ],
  },
  agents: {
    title: "Agents",
    newLabel: "＋ 新建 Agent",
    prefix: "◎",
    name: "Nova",
    pills: "",
    tabs: false,
    placeholder: "",
    tools: [],
    home: false,
    banner: null,
    showAgent: true,
    list: [
      listItem("agent", "Nova", "写作 · 结构 · 语气", { status: "wait", task: "wait", taskLabel: "等待确认", active: true }),
      listItem("agent", "Atlas", "实现 · 页面 · 脚本", { status: "fail", task: "fail", taskLabel: "失败" }),
    ],
  },
};
