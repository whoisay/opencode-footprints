/**
 * 足迹插件「选中跟随」回归检查（离屏渲染 + mock 宿主会话区滚动容器）。
 *
 * 运行前先构建：npm run build（脚本直接加载 ../dist/tui.js）。
 * 用法（需要 Bun；Windows 可直接运行同目录的 follow-regression.cmd）：
 *   bun --conditions=browser run scripts/follow-regression.ts
 * 退出码非 0 表示有断言失败。
 *
 * 覆盖：贴底发新消息时立刻选中最新（不等宿主滚动）、宿主滚到底后保持最新、
 * 内容不足一屏（无滚动条）选中最新、非贴底时跟随视口不误跳、
 * 流式 delta 事件不触发全量扫描、message.updated 仍触发刷新。
 *
 * 模拟的宿主结构：renderer.root 下有一个带 scrollTop / scrollHeight / viewport 的
 * 滚动容器，其子节点按 id 对应各条用户消息，screenY 随滚动位移变化——与
 * follow / detectCurrentNode 读取的字段一致。
 */
import { testRender } from "@opentui/solid"
import { createStore, produce } from "solid-js/store"
import plugin from "../dist/tui.js"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const c = (hex: string) => {
  const v = parseInt(hex.replace("#", ""), 16)
  return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255, a: 255 }
}
const theme = {
  text: {
    base: c("#CECDC3"), muted: c("#6F6E69"), faint: c("#6F6E69"),
    action: { primary: { base: c("#CECDC3"), selected: c("#DA702C"), focused: c("#FFFFFF") } },
    feedback: {
      success: { base: c("#879A39"), muted: c("#879A39") },
      warning: { base: c("#DA702C"), muted: c("#DA702C") },
      error: { base: c("#D14D41"), muted: c("#D14D41") },
      info: { base: c("#3AA99F"), muted: c("#3AA99F") },
    },
  },
  background: { base: c("#100F0F"), raised: { base: c("#1C1B1A"), high: c("#282726"), max: c("#343331") } },
  border: { base: c("#575653") },
}
function makeStore<T extends object>(initial: T) {
  const [value, set] = createStore<T>(structuredClone(initial))
  return [value, async (fn: (draft: T) => void) => { set(produce(fn as any)) }] as const
}

const DAY = (() => { const d = new Date(); d.setHours(10, 0, 0, 0); return d.getTime() })()
function mkMsg(i: number) {
  return {
    id: `msg_${i}`, type: "user", text: `消息${String(i + 1).padStart(2, "0")}`,
    files: [], time: { created: DAY + i * 60_000 },
  }
}

const results: Array<{ name: string; pass: boolean; detail: string }> = []
function check(name: string, pass: boolean, detail: string) {
  results.push({ name, pass, detail })
  console.log(`${pass ? "[PASS]" : "[FAIL]"} ${name} — ${detail}`)
}

async function mount(init: { count: number; scrollTop: number; scrollHeight: number; view: number }) {
  const messages = Array.from({ length: init.count }, (_, i) => mkMsg(i))
  const state = { scrollTop: init.scrollTop, scrollHeight: init.scrollHeight, view: init.view }
  let listCalls = 0
  let clientCalls = 0
  let listener: ((arg: any) => void) | undefined
  let claim: any

  const msgNodes = () => messages.map((m, i) => ({
    id: m.id,
    get screenY() { return 10 + i * 12 - state.scrollTop },
    getChildren: () => [],
  }))
  const mockScroll: any = {
    get scrollTop() { return state.scrollTop },
    get scrollHeight() { return state.scrollHeight },
    get viewport() { return { screenY: 10, height: state.view } },
    getChildren: () => msgNodes(),
  }
  const mockRoot: any = { getChildren: () => [mockScroll] }

  const context: any = {
    theme,
    options: { scroll: true, visibleRows: 10 },
    storage: {
      store: (_k: string, o: any) => makeStore(o.initial),
      memory: (_k: string, o: any) => makeStore(o.initial),
    },
    data: {
      session: { message: { list: () => { listCalls++; return messages } } },
      listen: (cb: (arg: any) => void) => { listener = cb; return () => { listener = undefined } },
    },
    client: { message: { list: async () => { clientCalls++; return { data: messages, cursor: { next: null } } } } },
    keymap: { layer: () => () => {}, dispatch: () => {} },
    ui: {
      slot: (cl: any) => { if (cl.append !== "app") claim = cl; return () => {} },
      toast: { show: () => {} },
    },
    renderer: { root: mockRoot },
  }
  plugin.setup(context)
  const setup = await testRender(() => claim.render({ sessionID: "ses_test" }), { width: 48, height: 26 })
  const frame = () => setup.captureCharFrame()
  const selectedLine = () => frame().split("\n").find((l) => l.includes("●")) ?? "(无选中行)"
  const waitFor = async (cond: () => boolean, timeout = 4000) => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (cond()) return true
      await sleep(30)
      await setup.flush().catch(() => {})
    }
    return cond()
  }
  return {
    messages, state, setup, frame, selectedLine, waitFor,
    fire: (type: string) => listener?.({ details: { type } }),
    listCalls: () => listCalls,
    clientCalls: () => clientCalls,
    setScrollTop: (v: number) => { state.scrollTop = v },
    dispose: async () => { await setup.dispose().catch(() => {}) },
  }
}

// ============ 场景 1：贴底时发出新对话，宿主尚未滚动 ============
{
  console.log("\n=== S1 贴底发新消息（scrollTop 未变，scrollHeight 变高）===")
  const m = await mount({ count: 6, scrollTop: 60, scrollHeight: 100, view: 40 })
  await m.waitFor(() => m.frame().includes("(6)"))
  await sleep(400)
  await m.setup.flush().catch(() => {})
  check("S1 初始贴底选中最新（消息06）", m.selectedLine().includes("消息06"), m.selectedLine().trim())

  // 用户发出第 7 条消息：列表新增、内容变高（100→112），但宿主 scrollTop 还是 60，没有开始滚动
  m.messages.push(mkMsg(6))
  m.state.scrollHeight = 112
  m.fire("message.updated")
  await sleep(500)
  await m.setup.flush().catch(() => {})
  const lineAfterSend = m.selectedLine()
  check("S1 新消息入列（列表出现消息07）", m.frame().includes("消息07"), m.frame().includes("消息07") ? "列表已出现" : "列表未出现")
  check("S1 发消息后立刻选中最新（消息07）", lineAfterSend.includes("消息07"), lineAfterSend.trim())

  // 之后模型开始输出 / 宿主滚到底（scrollTop 72）
  m.setScrollTop(72)
  await sleep(400)
  await m.setup.flush().catch(() => {})
  check("S1 宿主滚到底后仍选中最新（消息07）", m.selectedLine().includes("消息07"), m.selectedLine().trim())

  // 事件风暴：流式增量事件不应触发 mergeLocal 的 message.list 扫描
  const beforeList = m.listCalls()
  for (let i = 0; i < 50; i++) m.fire("session.text.delta")
  for (let i = 0; i < 50; i++) m.fire("message.part.delta")
  for (let i = 0; i < 20; i++) m.fire("session.reasoning.delta")
  for (let i = 0; i < 20; i++) m.fire("session.tool.input.delta")
  const deltaCalls = m.listCalls() - beforeList
  check("S1 流式 delta 事件不触发全量扫描（140 事件 → 0 次 list）", deltaCalls === 0, `list 调用 +${deltaCalls}`)
  const beforeUpdate = m.listCalls()
  m.fire("message.updated")
  check("S1 message.updated 仍触发刷新", m.listCalls() - beforeUpdate >= 1, `list 调用 +${m.listCalls() - beforeUpdate}`)
  await m.dispose()
}

// ============ 场景 2：内容不足一屏（total <= view） ============
{
  console.log("\n=== S2 内容不足一屏（3 条消息，scrollHeight=30 < view=40）===")
  const m = await mount({ count: 3, scrollTop: 0, scrollHeight: 30, view: 40 })
  await m.waitFor(() => m.frame().includes("(3)"))
  await sleep(400)
  await m.setup.flush().catch(() => {})
  check("S2 无滚动条时选中最新（消息03）", m.selectedLine().includes("消息03"), m.selectedLine().trim())
  await m.dispose()
}

// ============ 场景 3：非贴底（用户在看历史中间）不应被强行拉到最新 ============
{
  console.log("\n=== S3 非贴底（scrollTop=10，视口顶部是消息01）===")
  const m = await mount({ count: 6, scrollTop: 10, scrollHeight: 100, view: 40 })
  await m.waitFor(() => m.frame().includes("(6)"))
  await sleep(400)
  await m.setup.flush().catch(() => {})
  const line = m.selectedLine()
  check("S3 非贴底时跟随视口（选中消息01，不是最新）", line.includes("消息01") && !line.includes("消息06"), line.trim())
  await m.dispose()
}

const fails = results.filter((r) => !r.pass)
console.log(`\n===== ${results.length - fails.length}/${results.length} PASS, ${fails.length} FAIL =====`)
process.exit(fails.length > 0 ? 1 : 0)
