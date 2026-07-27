[foundry-local-sdk](../README.md) / FoundryLocalAcpAgent

# Class: FoundryLocalAcpAgent

ACP agent adapter that turns a Foundry Local Responses model into a
session-oriented ACP server.

The adapter keeps lightweight in-memory session state, supports stable ACP
v1 session lifecycle methods (`session/new`, `session/load`, `session/list`,
`session/resume`, `session/delete`, `session/close`, `session/prompt`,
`session/cancel`), replays prior `session/update` notifications on load, and
streams model output as `agent_message_chunk` updates, and maps model
function calls to ACP tool-call lifecycle updates.

The bridge intentionally rejects non-empty `mcpServers` because Foundry Local
exposes model inference, not an MCP host runtime.

## Constructors

### Constructor

```ts
new FoundryLocalAcpAgent(options): FoundryLocalAcpAgent;
```

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `options` | [`FoundryLocalAcpAgentOptions`](../README.md#foundrylocalacpagentoptions) |

#### Returns

`FoundryLocalAcpAgent`

## Accessors

### app

#### Get Signature

```ts
get app(): AgentApp;
```

ACP agent application that can be connected to an ACP stream.

##### Returns

`AgentApp`

## Methods

### close()

```ts
close(): Promise<void>;
```

Aborts any in-flight prompts and closes the bridge state.

#### Returns

`Promise`\<`void`\>

***

### getConnectionInfo()

```ts
getConnectionInfo(): Promise<FoundryLocalAcpConnectionInfo>;
```

Returns stable-v1 connection details and models currently ready for ACP sessions.

#### Returns

`Promise`\<[`FoundryLocalAcpConnectionInfo`](../README.md#foundrylocalacpconnectioninfo)\>
