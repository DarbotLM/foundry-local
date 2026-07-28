# Foundry Local JS SDK

The Foundry Local JS SDK provides a JavaScript/TypeScript interface for running AI models locally on your machine. Discover, download, load, and run inference — all without cloud dependencies.

## Features

- **Local-first AI** — Run models entirely on your machine with no cloud calls
- **Model catalog** — Browse and discover available models, check what's cached or loaded
- **Automatic model management** — Download, load, unload, and remove models from cache
- **Chat completions** — OpenAI-compatible chat API with both synchronous and streaming responses
- **Embeddings** — Generate text embeddings via OpenAI-compatible API
- **Audio transcription** — Transcribe audio files locally with streaming support
- **Multi-variant models** — Models can have multiple variants (e.g., different quantizations) with automatic selection of the best cached variant
- **Embedded web service** — Start a local HTTP service for OpenAI-compatible API access
- **ACP bridge** — Expose loaded local models to ACP v1 clients over stdio with model selection, streaming, cancellation, and permission-aware host tools
- **WinML support** — Automatic execution provider download on Windows for NPU/GPU acceleration
- **Configurable inference** — Control temperature, max tokens, top-k, top-p, frequency penalty, and more

## Installation

```bash
npm install foundry-local-sdk
```

## TypeScript support

The package is authored in TypeScript and ships with bundled type declarations (`.d.ts` files) alongside the compiled JavaScript. No `@types/foundry-local-sdk` package or manual ambient declarations are needed.

Importing from `foundry-local-sdk` in a TypeScript project gives you full type information and IntelliSense for every public API, including `FoundryLocalManager`, `FoundryLocalAcpAgent`, `Catalog`, `ChatClient`, `AudioClient`, `EmbeddingClient`, `ResponsesClient`, `LiveAudioTranscriptionSession`, and all of their associated option and response types.

## WinML: Automatic Hardware Acceleration (Windows)

On Windows, install the WinML package to enable automatic execution provider management. The SDK will automatically discover, download, and register hardware-specific execution providers (e.g., Qualcomm QNN for NPU acceleration) via the Windows App Runtime — no manual driver or EP setup required.

> **Note:** `foundry-local-sdk-winml` is a Windows-only package. Its install script downloads WinML artifacts during installation and may fail on macOS or Linux.
```bash
npm install foundry-local-sdk-winml
```

When WinML is enabled:
- Execution providers like `QNNExecutionProvider`, `OpenVINOExecutionProvider`, etc. are downloaded and registered on the fly, enabling NPU/GPU acceleration without manual configuration
- **No code changes needed** — your application code stays the same whether WinML is enabled or not

### Explicit EP Management

You can explicitly discover and download execution providers using the `discoverEps()` and `downloadAndRegisterEps()` methods:

```typescript
// Discover available EPs and their status
const eps = manager.discoverEps();
for (const ep of eps) {
    console.log(`${ep.name} — registered: ${ep.isRegistered}`);
}

// Download and register all available EPs
const result = await manager.downloadAndRegisterEps();
console.log(`Success: ${result.success}, Status: ${result.status}`);

// Download only specific EPs
const result2 = await manager.downloadAndRegisterEps([eps[0].name]);
```

#### Per-EP download progress

Pass an optional `progressCallback` to receive `(epName, percent)` updates as each EP downloads (`percent` is 0–100):

```typescript
let currentEp = '';
await manager.downloadAndRegisterEps((epName, percent) => {
    if (epName !== currentEp) {
        if (currentEp !== '') {
            process.stdout.write('\n');
        }
        currentEp = epName;
    }
    process.stdout.write(`\r  ${epName}  ${percent.toFixed(1)}%`);
});
process.stdout.write('\n');
```

#### Cancelling model and EP downloads

Use an `AbortController` with either `downloadAndRegisterEps()` or `model.download()`. Aborting the signal rejects the in-progress download promise.

```typescript
// manager and model already initialized
const controller = new AbortController();
setTimeout(() => controller.abort(), 5000);

await manager.downloadAndRegisterEps(controller.signal);
await model.download(controller.signal);
```

Catalog access does not block on EP downloads. Call `downloadAndRegisterEps()` when you need hardware-accelerated execution providers.

## Quick Start

```typescript
import { FoundryLocalManager } from 'foundry-local-sdk';

const manager = FoundryLocalManager.create({
    appName: 'foundry_local_samples',
    logLevel: 'info'
});

// Get the model object
const modelAlias = 'qwen2.5-0.5b';
const model = await manager.catalog.getModel(modelAlias);

// Download the model
console.log(`\nDownloading model ${modelAlias}...`);
await model.download((progress) => {
    process.stdout.write(`\rDownloading... ${progress.toFixed(2)}%`);
});

// Load the model
await model.load();

// Create chat client
const chatClient = model.createChatClient();

// Example chat completion
console.log('\nTesting chat completion...');
const completion = await chatClient.completeChat([
    { role: 'user', content: 'Why is the sky blue?' }
]);
console.log(completion.choices[0]?.message?.content);

// Example streaming completion
console.log('\nTesting streaming completion...');
for await (const chunk of chatClient.completeStreamingChat(
    [{ role: 'user', content: 'Write a short poem about programming.' }]
)) {
    const content = chunk.choices?.[0]?.delta?.content;
    if (content) {
        process.stdout.write(content);
    }
}
console.log('\n');

// Unload the model
await model.unload();
```

## Usage

### Browsing the Model Catalog

The `Catalog` lets you discover what models are available, which are already cached locally, and which are currently loaded in memory.

```typescript
const catalog = manager.catalog;

// List all available models
const models = await catalog.getModels();
models.forEach(model => {
    console.log(`${model.alias} — cached: ${model.isCached}`);
});

// See what's already downloaded
const cached = await catalog.getCachedModels();

// See what's currently loaded in memory
const loaded = await catalog.getLoadedModels();
```

### Loading and Running Models

Each model can have multiple variants (different quantizations or formats). The SDK automatically selects the best available variant, preferring cached versions. All models implement the `IModel` interface.

```typescript
const model = await catalog.getModel('qwen2.5-0.5b');

// Download if not cached (with optional progress tracking)
if (!model.isCached) {
    await model.download((progress) => {
        console.log(`Download: ${progress}%`);
    });
}

// Load into memory and run inference
await model.load();
const chatClient = model.createChatClient();
```

You can also select a specific variant manually:

```typescript
const variants = model.variants;
model.selectVariant(variants[0]);
```

### Chat Completions

The `ChatClient` follows the OpenAI Chat Completion API structure.

```typescript
const chatClient = model.createChatClient();

// Configure settings
chatClient.settings.temperature = 0.7;
chatClient.settings.maxTokens = 800;
chatClient.settings.topP = 0.9;

// Synchronous completion
const response = await chatClient.completeChat([
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'Explain quantum computing in simple terms.' }
]);
console.log(response.choices[0].message.content);
```

### Streaming Responses

For real-time output, use streaming:

```typescript
for await (const chunk of chatClient.completeStreamingChat(
    [{ role: 'user', content: 'Write a short poem about programming.' }]
)) {
    const content = chunk.choices?.[0]?.delta?.content;
    if (content) {
        process.stdout.write(content);
    }
}
```

### Agent Client Protocol (ACP)

`FoundryLocalAcpAgent` adapts the Foundry Local Responses API to an ACP server.
It supports `initialize`, `session/new`, `session/load`, `session/list`,
`session/resume`, `session/close`, `session/delete`, `session/prompt`,
`session/cancel`, and the `foundry-local.model` session configuration option.

```typescript
import { Readable, Writable } from 'node:stream';
import { ndJsonStream } from '@agentclientprotocol/sdk';
import { FoundryLocalAcpAgent, FoundryLocalManager } from 'foundry-local-sdk';

const manager = FoundryLocalManager.create({ appName: 'my-acp-agent' });
const model = await manager.catalog.getModel('phi-4-mini');
if (!model.isCached) {
    await model.download();
}
await model.load();
manager.startWebService();

const acpAgent = new FoundryLocalAcpAgent({
    manager,
    modelId: model.id,
    instructions: 'You are a helpful local coding assistant.',
    tools: [{
        name: 'describe_workspace',
        description: 'Describe the ACP workspace roots',
        parameters: {
            type: 'object',
            properties: {},
            additionalProperties: false,
        },
        kind: 'read',
        execute(_input, context) {
            return JSON.stringify({
                cwd: context.session.cwd,
                additionalDirectories: context.session.additionalDirectories,
            });
        },
    }],
});

const stream = ndJsonStream(
    Writable.toWeb(process.stdout),
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
);

const connection = acpAgent.app.connect(stream);
await connection.closed;
await acpAgent.close();
```

See [`examples/acp-agent.ts`](./examples/acp-agent.ts) for a runnable stdio
example. The example downloads and loads its configured model before accepting
ACP traffic; the adapter itself does not download or load models.

#### Adapter APIs

- `app` is the `AgentApp` connected to an ACP byte stream. For stdio, pass an
  `ndJsonStream` built from stdin and stdout as shown above.
- `getConnectionInfo()` returns the `acp-integration/v1` manifest, ACP v1
  negotiation details, `stdio` transport, the `foundry-local.model` config ID,
  discovered models, and optional ACP v2 draft metadata.
- `close()` aborts all in-flight prompts and marks the adapter's in-memory
  sessions closed.
- `discoverModels` is an optional constructor callback for hosts that perform
  their own model routing. It returns `FoundryLocalAcpModelInfo[]`; each entry
  needs a non-empty `id` and `name`.
- `tools` is an optional constructor array of host-implemented function tools.
  Each tool supplies a name, optional Responses-compatible JSON schema,
  optional ACP `kind`, optional permission policy, and an `execute()` function.

#### Protocol metadata and KG3D projection

ACP v1 is always the default and only negotiated protocol version:

```text
integrationId: acp-integration/v1
JSON-RPC: 2.0
defaultVersion: 1
supportedVersions: [1]
transport: stdio
```

The adapter publishes its normalized descriptor and capabilities under
`_meta["acp-integration/v1"]`. Set `acpV2Draft: true`, or provide
`manifest.protocol.acp.acpV2Draft: true`, only to advertise gated v2 draft
metadata. The v2 object is marked `metadataOnly`; negotiation and message
handling remain ACP v1.

`projectIntegration` accepts either the structural object returned by
`KG3D.ACP.projectIntegration()` or a synchronous callback that returns it,
without taking a runtime dependency on KG3D:

```typescript
const acpAgent = new FoundryLocalAcpAgent({
    manager,
    modelId: model.id,
    projectIntegration: KG3D.ACP.projectIntegration(),
});
```

The projection must contain `manifest.protocol.acp` with identifier
`acp-integration/v1`, JSON-RPC `2.0`, and `defaultVersion: 1`. Other structural
fields from the projection are retained in ACP metadata.

#### Model discovery and configuration

When `manager` is supplied, the adapter discovers models through
`manager.catalog.getLoadedModels()`. A configured `modelId` is also offered as
the default even when it is not in that loaded-model result, but the host must
still make it ready for inference. A custom `discoverModels` callback replaces
manager discovery and can expose models routed by the embedding host.

ACP sessions receive a select option with ID `foundry-local.model`. Changing it
is allowed only to a currently discovered model, is rejected while a prompt is
running, and clears the previous Responses conversation ID so the next turn
starts model-specific continuity. Discovery never downloads or loads a model.

#### Streaming, cancellation, and tools

Responses text deltas become ACP `agent_message_chunk` updates; terminal
Responses usage becomes `usage_update`. If a provider returns only a completed
response, the adapter emits its output as message chunks. `session/cancel`
aborts the active Responses request and the `AbortSignal` passed to host tools,
then returns the `cancelled` stop reason.

Host tools are sent to the model as Responses function definitions. Streamed
function arguments become ACP `tool_call` and `tool_call_update` notifications.
The tool's return value is sent back as `function_call_output`, and inference
continues with the prior response ID. Tool calls run sequentially; parallel
tool calls are disabled, and `maxToolRounds` defaults to 8.

`requiresPermission` can be `true` or an input-aware callback. The client is
offered allow-once, always-allow, reject-once, and always-reject choices.
"Always" decisions are scoped to the current in-memory session. Tools that do
not request permission execute directly.

#### WinLM connection

WinLM can launch the example directly as an ACP stdio subprocess:

```json
{
  "command": "npm.cmd",
  "args": ["--silent", "run", "example:acp"],
  "cwd": "E:\\Foundry-Local\\sdk\\js",
  "env": {
    "FOUNDRY_MODEL_ALIAS": "phi-4-mini"
  }
}
```

Use ACP v1 for integration `acp-integration/v1`. JSON-RPC is carried on the
child process stdin/stdout, while example lifecycle messages use stderr. Do not
allocate or configure a new ACP port: `npm.cmd run example:acp` launches the
stdio bridge, and ACP itself opens no TCP listener. The example starts the
Foundry Local embedded Responses service only when the SDK requires it.

#### Related ACP implementations

`FoundryLocalAcpAgent` is deliberately narrow: it exposes the session and
prompt methods listed above and nothing else. Two other ACP agents ship in the
same stack and cover different ground.

| Implementation | Role | Scope |
| --- | --- | --- |
| `FoundryLocalAcpAgent` | Agent | Foundry Local Responses API over ACP v1, session lifecycle and prompt execution, `foundry-local.model` config option |
| WinLM `ACPServer` | Agent | Session replay, streamed plans and tool state, client filesystem and terminal bridges, session-scoped stdio MCP tools; `authenticate` is not implemented or advertised |
| `@darbotlabs/adaptive-manifest-protocol` `amp-acp` | Agent | Full catalogued ACP surface including `authenticate`, `logout`, and the unstable `document/*`, `providers/*`, `nes/*`, and `mcp/*` methods |

None of these agents connect to each other. They are alternative agents for the
same ACP client, and a connection speaks exactly one negotiated major version.
Do not read another implementation's coverage as a capability of this adapter;
call `getConnectionInfo()` for what this adapter actually negotiates.
#### Current limitations

- Session state and permission decisions are in memory and do not survive process restart.
- MCP server configurations are rejected; tools must be supplied by the embedding host.
- Manager discovery includes loaded models plus an explicitly configured default model; model readiness, download, and load remain the host's responsibility.
- Image and audio prompt blocks are described as metadata, not passed as native multimodal Responses input.
- v2 draft data is opt-in discovery metadata only, not protocol-v2 compatibility.

#### Build, typecheck, and ACP tests

Run these existing commands from `sdk/js`:

```bash
npm run build
npx tsc -p tsconfig.json --noEmit
npx mocha --import=tsx test/acp/foundryLocalAcpAgent.test.ts
```

### Embeddings

Generate text embeddings using the `EmbeddingClient`:

```typescript
const embeddingClient = model.createEmbeddingClient();

// Single input
const response = await embeddingClient.generateEmbedding(
    'The quick brown fox jumps over the lazy dog'
);
const embedding = response.data[0].embedding; // number[]
console.log(`Dimensions: ${embedding.length}`);

// Batch input
const batchResponse = await embeddingClient.generateEmbeddings([
    'The quick brown fox',
    'The capital of France is Paris'
]);
// batchResponse.data[0].embedding, batchResponse.data[1].embedding
```

### Audio Transcription

Transcribe audio files locally using the `AudioClient`:

```typescript
const audioClient = model.createAudioClient();
audioClient.settings.language = 'en';

// Synchronous transcription
const result = await audioClient.transcribe('/path/to/audio.wav');

// Streaming transcription
for await (const chunk of audioClient.transcribeStreaming('/path/to/audio.wav')) {
    console.log(chunk);
}
```

### Embedded Web Service

Start a local HTTP server that exposes an OpenAI-compatible API:

```typescript
manager.startWebService();
console.log('Service running at:', manager.urls);

// Use with any OpenAI-compatible client library
// ...

manager.stopWebService();
```

### Configuration

The SDK is configured via `FoundryLocalConfig` when creating the manager:

| Option | Description | Default |
|--------|-------------|---------|
| `appName` | **Required.** Application name for logs and telemetry. | — |
| `appDataDir` | Directory where application data should be stored | `~/.{appName}` |
| `logLevel` | Logging level: `trace`, `debug`, `info`, `warn`, `error`, `fatal` | `warn` |
| `modelCacheDir` | Directory for downloaded models | `~/.{appName}/cache/models` |
| `logsDir` | Directory for log files | `~/.{appName}/logs` |
| `libraryPath` | Path to native Foundry Local Core libraries | Auto-discovered |
| `serviceEndpoint` | URL of an existing external service to connect to | — |
| `webServiceUrls` | URL(s) for the embedded web service to bind to | — |

## API Reference

Auto-generated class documentation lives in [`docs/classes/`](docs/classes/):

- [FoundryLocalManager](docs/classes/FoundryLocalManager.md) — SDK entry point, web service management
- [Catalog](docs/classes/Catalog.md) — Model discovery and browsing
- [IModel](docs/README.md#imodel) — Model interface: variant selection, download, load, inference
- [ChatClient](docs/classes/ChatClient.md) — Chat completions (sync and streaming)
- [AudioClient](docs/classes/AudioClient.md) — Audio transcription (sync and streaming)
- [FoundryLocalAcpAgent](docs/classes/FoundryLocalAcpAgent.md) — ACP v1 session bridge, model selection, streaming, cancellation, and host tools
- [ModelLoadManager](docs/classes/ModelLoadManager.md) — Low-level model loading management

## Contributing: Building from Source

### Prerequisites

- **Node.js 20+**
- **Python 3.x** — required by `node-gyp` for compiling the native addon
- **C/C++ toolchain**:
  - **Windows**: Visual Studio Build Tools (the "Desktop development with C++" workload)
  - **Linux**: `build-essential` (`apt install build-essential`)
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`)

### Build Steps

```bash
# 1. Install JS dependencies (also downloads native core binaries)
npm install

# 2. Build the Node-API native addon (compiles C code and copies to prebuilds/)
npm run build:native

# 3. Build the TypeScript source
npm run build

# 4. Run tests
npm test

# 5. Pack the SDK into a .tgz (includes prebuilt addon for your platform)
npm run pack
```

> **Note:** `npm run build:native` compiles the addon only for your current platform. The published npm package includes prebuilt addons for all supported platforms (win32-x64, win32-arm64, linux-x64, darwin-arm64), which are compiled in CI.

## Running Tests

```bash
npm test
```

See `test/README.md` for details on prerequisites and setup.

## Running Examples

```bash
npm run example
```

This runs the chat completion example in `examples/chat-completion.ts`.
