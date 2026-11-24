/**
 * Adapter from the pre-2.0 `ClientSideConnection` shape to the ACP SDK 2.x
 * client app, for the test harnesses in `scripts/`.
 *
 * Those scripts implement a mock editor as a plain object whose methods are
 * named after the old connection API (`sessionUpdate`, `requestPermission`,
 * `createTerminal`, `unstable_createElicitation`, …) and then drive the agent
 * through `initialize` / `newSession` / `prompt` / … This module keeps both
 * halves working: it registers the object's methods on a `client()` app by
 * protocol method constant, and returns a thin peer object exposing the old
 * request names over `ClientContext.request()`.
 *
 * It is test scaffolding, not part of the shipped bridge: `lib/` speaks the app
 * API directly.
 */
import { client, methods } from '@agentclientprotocol/sdk/unstable'

/** Agent-side requests this harness uses, keyed by their old connection name. */
const AGENT_REQUESTS = {
  initialize: methods.agent.initialize,
  authenticate: methods.agent.authenticate,
  newSession: methods.agent.session.new,
  loadSession: methods.agent.session.load,
  resumeSession: methods.agent.session.resume,
  prompt: methods.agent.session.prompt,
  setSessionMode: methods.agent.session.setMode,
  setSessionConfigOption: methods.agent.session.setConfigOption,
  listSessions: methods.agent.session.list,
  closeSession: methods.agent.session.close,
  deleteSession: methods.agent.session.delete,
}

/**
 * Client-side requests the mock editor may implement, with the member names the
 * harnesses already use. `createElicitation` accepts the pre-2.0
 * `unstable_createElicitation` name as a fallback.
 */
const CLIENT_REQUESTS = [
  [methods.client.session.requestPermission, 'requestPermission'],
  [methods.client.fs.readTextFile, 'readTextFile'],
  [methods.client.fs.writeTextFile, 'writeTextFile'],
  [methods.client.terminal.create, 'createTerminal'],
  [methods.client.terminal.output, 'terminalOutput'],
  [methods.client.terminal.waitForExit, 'waitForTerminalExit'],
  [methods.client.terminal.release, 'releaseTerminal'],
  [methods.client.terminal.kill, 'killTerminal'],
  [methods.client.elicitation.create, 'createElicitation'],
]

/**
 * Serve `implementation` as an ACP client over `stream` and return a peer object
 * with the pre-2.0 method names plus `closed` / `close`.
 */
export function connectClient(implementation, stream, { name = 'dsh-acp-test-client' } = {}) {
  const app = client({ name })
  for (const [method, member] of CLIENT_REQUESTS) {
    const handler = implementation[member]
      ?? (member === 'createElicitation' ? implementation.unstable_createElicitation : undefined)
    if (typeof handler !== 'function') continue
    app.onRequest(method, ({ params }) => handler.call(implementation, params))
  }
  if (typeof implementation.sessionUpdate === 'function') {
    app.onNotification(methods.client.session.update, ({ params }) => implementation.sessionUpdate(params))
  }
  const connection = app.connect(stream)
  const context = connection.agent

  const peer = {
    closed: connection.closed,
    close: (error) => connection.close(error),
    /** Escape hatch for methods this adapter does not name. */
    request: (method, params) => context.request(method, params),
    notify: (method, params) => context.notify(method, params),
  }
  for (const [member, method] of Object.entries(AGENT_REQUESTS)) {
    peer[member] = (params) => context.request(method, params)
  }
  // `session/cancel` is a notification in the protocol.
  peer.cancel = (params) => context.notify(methods.agent.session.cancel, params)
  return peer
}
