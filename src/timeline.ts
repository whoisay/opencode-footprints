/**
 * 时间线的纯逻辑：文本截断、消息转节点、按日期分组、分组截断。
 *
 * 抽出来的唯一目的：能被 node:test 直接覆盖。
 * 这些函数决定侧边栏显示什么，而 TUI 的渲染结果没法自动验证；
 * 它们本身没有副作用，正好可以测。
 *
 * 这个文件不允许引入运行时依赖，只能有纯函数。
 */

export type TimelineNode = {
  id: string
  created: number
  summary: string
  /** 完整消息文本（多行已合并），hover 时折行显示 */
  full: string
}

export type TimelineGroup = {
  key: string
  label: string
  nodes: TimelineNode[]
}

/**
 * 只依赖这几个字段，避免和 @opencode/client 的类型耦合，测试也好造数据。
 * 真实的 UserMessage 结构兼容它。
 */
export interface UserMessageLike {
  id: string
  text?: string | null
  files?: readonly unknown[] | null
  time: { created: number }
}

/**
 * 判断一个 Unicode 码点在终端里是否占 2 列。
 *
 * 之前用「> 0xff 就是 2 列」一刀切，把 `…`、`─`、`●`、`◆` 这些
 * 宽度为 1 的符号也当成 2 列：
 * - 摘要明明还能多放 1 列内容，却提前截断；
 * - 日期标题的横线填充用 displayWidth 推算时会被少算一半列数。
 * 这里只把真正的全角/东亚宽字符和 emoji 记为 2 列，其余（含 UI 符号）按 1 列。
 */
function isWideCode(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) || // 谚文字母
    (code >= 0x2e80 && code <= 0x303e) || // CJK 部首、符号和标点
    (code >= 0x3041 && code <= 0x33ff) || // 假名、注音、CJK 兼容符号
    (code >= 0x3400 && code <= 0x4dbf) || // CJK 扩展 A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK 基本区
    (code >= 0xa000 && code <= 0xa4cf) || // 彝文
    (code >= 0xac00 && code <= 0xd7a3) || // 谚文音节
    (code >= 0xf900 && code <= 0xfaff) || // CJK 兼容表意文字
    (code >= 0xfe30 && code <= 0xfe4f) || // CJK 兼容形式
    (code >= 0xff00 && code <= 0xff60) || // 全角 ASCII / 标点
    (code >= 0xffe0 && code <= 0xffe6) || // 全角货币符号
    (code >= 0x1f000 && code <= 0x1faff) || // emoji 与麻将/扑克等符号
    (code >= 0x20000 && code <= 0x3fffd) // CJK 扩展 B 及以后
  )
}

/** 单个字符的终端显示宽度。 */
export function charWidth(char: string): number {
  return isWideCode(char.codePointAt(0) ?? 0) ? 2 : 1
}

/** 计算字符串的终端显示宽度（CJK 记 2 列，UI 符号记 1 列）。 */
export function displayWidth(value: string): number {
  let width = 0
  for (const char of value) width += charWidth(char)
  return width
}

/** 按终端显示宽度截断，超出时追加省略号。 */
export function truncate(value: string, max: number): string {
  if (displayWidth(value) <= max) return value
  if (max <= 0) return ""
  // 省略号 U+2026 在终端里只占 1 列，预留 1 列即可。
  const limit = Math.max(0, max - 1)
  let out = ""
  let width = 0
  for (const char of value) {
    const w = charWidth(char)
    if (width + w > limit) break
    out += char
    width += w
  }
  return out + "…"
}

export function timelineNode(message: UserMessageLike): TimelineNode {
  const lines = (message.text ?? "")
    .split("\n")
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
  const files = message.files?.length ?? 0
  const first = lines[0] ?? (files > 0 ? `[附件 ×${files}]` : "(空消息)")
  return {
    id: message.id,
    created: message.time.created,
    // 摘要不再预截到 34 列：列表会按面板实际宽度再截断，
    // 宽侧栏里预截太短会让每行都白白多出一截空白。
    summary: truncate(first, 80),
    // 完整文本（多行合并成一段，便于折行显示），留 400 字上限防止极端长消息
    full: truncate(lines.join(" ") || first, 400),
  }
}

export function sameTimelineNode(a: TimelineNode, b: TimelineNode): boolean {
  return a.created === b.created && a.summary === b.summary && a.full === b.full
}

function pad(value: number): string {
  return value.toString().padStart(2, "0")
}

export function dateKey(created: number): string {
  const date = new Date(created)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function formatDate(created: number): string {
  const date = new Date(created)
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function formatTime(created: number): string {
  const date = new Date(created)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 按本地日期把节点切成组，输入顺序即为输出顺序。 */
export function groupNodes(values: readonly TimelineNode[]): TimelineGroup[] {
  const groups: TimelineGroup[] = []
  for (const node of values) {
    const key = dateKey(node.created)
    const previous = groups[groups.length - 1]
    if (previous?.key === key) {
      previous.nodes.push(node)
      continue
    }
    groups.push({ key, label: formatDate(node.created), nodes: [node] })
  }
  return groups
}

/**
 * 只保留最近 nodeLimit 条节点，从最后一组往前取，组内保留尾部。
 * 用于「消息少时按行数收缩面板」和「只显示最近几条」两种场景。
 */
export function latestGroups(groups: readonly TimelineGroup[], nodeLimit: number): TimelineGroup[] {
  const shown: TimelineGroup[] = []
  let remaining = nodeLimit
  for (let index = groups.length - 1; index >= 0 && remaining > 0; index--) {
    const group = groups[index]
    if (!group) continue
    const nodes = group.nodes.slice(Math.max(0, group.nodes.length - remaining))
    shown.unshift({ ...group, nodes })
    remaining -= nodes.length
  }
  return shown
}

/** 宿主跳转命令可定位的用户消息（与宿主实现一致：跳过空白文本消息）。 */
export function navigable(node: UserMessageLike): boolean {
  return (node.text ?? "").trim().length > 0
}

/**
 * 宿主会话区是否处于「贴底」（视口停在最新消息处）。
 *
 * 贴底时应选中最新那条用户消息。除了「剩余可滚不足半行」的常规贴底，
 * 内容不足一屏（total <= view，根本没有滚动条）也算贴底——旧逻辑把这种
 * 情况漏进了「按视口顶部反查」的分支，短会话里会一直选中第一条。
 */
export function viewportAtBottom(offset: number, total: number, view: number): boolean {
  if (!(view > 0) || !Number.isFinite(offset) || !Number.isFinite(total)) return false
  if (total <= view + 0.5) return true
  return offset >= total - view - 0.5
}
