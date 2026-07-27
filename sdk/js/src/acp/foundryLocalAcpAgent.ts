import path from 'node:path';

import {
    PROTOCOL_VERSION,
    agent as createAcpAgentApp,
    methods,
    type AgentApp,
    type AgentCapabilities,
    type AgentContext,
    type CloseSessionRequest,
    type CloseSessionResponse,
    type ContentBlock,
    type DeleteSessionRequest,
    type DeleteSessionResponse,
    type InitializeRequest,
    type InitializeResponse,
    type ListSessionsRequest,
    type ListSessionsResponse,
    type LoadSessionRequest,
    type LoadSessionResponse,
    type NewSessionRequest,
    type NewSessionResponse,
    type PromptRequest,
    type PromptResponse,
    type RequestPermissionRequest,
    type RequestPermissionResponse,
    type ResumeSessionRequest,
    type ResumeSessionResponse,
    type SessionConfigOption,
    type SessionInfo,
    type SessionNotification,
    type SessionUpdate,
    type SetSessionConfigOptionRequest,
    type SetSessionConfigOptionResponse,
    type ToolCallContent,
} from '@agentclientprotocol/sdk';

import type {
    FunctionCallItem,
    FunctionCallOutputItem,
    FunctionToolDefinition,
    ResponseCreateParams,
    ResponseInputItem,
    ResponseObject,
    StreamingEvent,
} from '../types.js';
import type {
    FoundryLocalAcpAgentOptions,
    FoundryLocalAcpConnectionInfo,
    FoundryLocalAcpIntegrationProjection,
    FoundryLocalAcpModelInfo,
    FoundryLocalAcpModelProvider,
    FoundryLocalAcpResponsesClient,
    FoundryLocalAcpResponsesClientFactory,
    FoundryLocalAcpSession,
    FoundryLocalAcpTool,
    FoundryLocalAcpToolContext,
    FoundryLocalAcpToolResult,
} from './foundryLocalAcpTypes.js';
import { FOUNDRY_LOCAL_ACP_INTEGRATION_ID } from './foundryLocalAcpTypes.js';

const DEFAULT_PAGE_SIZE = 50;
const DEFAULT_MAX_TOOL_ROUNDS = 8;
const DEFAULT_AGENT_NAME = 'foundry-local-acp-agent';
const MODEL_CONFIG_ID = 'foundry-local.model';
const FOUNDRY_LOCAL_META_KEY = FOUNDRY_LOCAL_ACP_INTEGRATION_ID;

type SessionRecord = FoundryLocalAcpSession & {
    mcpServers: NewSessionRequest['mcpServers'];
    models: FoundryLocalAcpModelInfo[];
    notifications: SessionNotification[];
    approvedTools: Set<string>;
    deniedTools: Set<string>;
    activeAbortController?: AbortController;
};

type PendingToolCall = {
    itemId: string;
    callId: string;
    name: string;
    arguments: string;
    announced: boolean;
};

type ModelRoundResult = {
    response: ResponseObject;
    functionCalls: FunctionCallItem[];
    sawAssistantContent: boolean;
    sawRefusal: boolean;
};

/**
 * ACP agent adapter that turns a Foundry Local Responses model into a
 * session-oriented ACP server.
 *
 * The adapter keeps lightweight in-memory session state, supports stable ACP
 * v1 session lifecycle methods (`session/new`, `session/load`, `session/list`,
 * `session/resume`, `session/delete`, `session/close`, `session/prompt`,
 * `session/cancel`), replays prior `session/update` notifications on load, and
 * streams model output as `agent_message_chunk` updates, and maps model
 * function calls to ACP tool-call lifecycle updates.
 *
 * The bridge intentionally rejects non-empty `mcpServers` because Foundry Local
 * exposes model inference, not an MCP host runtime.
 */
export class FoundryLocalAcpAgent {
    private readonly options: Required<
        Pick<FoundryLocalAcpAgentOptions, 'pageSize' | 'maxToolRounds'>
    > & FoundryLocalAcpAgentOptions;
    private readonly sessions = new Map<string, SessionRecord>();
    private readonly agentCapabilities: AgentCapabilities;
    private readonly clientFactory: FoundryLocalAcpResponsesClientFactory;
    private readonly modelProvider?: FoundryLocalAcpModelProvider;
    private readonly integrationProjection?: FoundryLocalAcpIntegrationProjection;
    private readonly acpV2Draft: boolean;
    private readonly tools = new Map<string, FoundryLocalAcpTool>();
    private readonly _app: AgentApp;

    constructor(options: FoundryLocalAcpAgentOptions) {
        this.options = {
            ...options,
            pageSize: options.pageSize ?? DEFAULT_PAGE_SIZE,
            maxToolRounds: options.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS,
        };

        if (!Number.isInteger(this.options.maxToolRounds) || this.options.maxToolRounds < 1) {
            throw new Error('maxToolRounds must be a positive integer.');
        }

        const integrationProjection = typeof options.projectIntegration === 'function'
            ? options.projectIntegration()
            : options.projectIntegration;
        const acpDescriptor = integrationProjection?.manifest?.protocol?.acp;
        if (
            acpDescriptor
            && acpDescriptor.identifier !== FOUNDRY_LOCAL_ACP_INTEGRATION_ID
        ) {
            throw new Error(
                `projectIntegration().manifest.protocol.acp must use identifier ${FOUNDRY_LOCAL_ACP_INTEGRATION_ID}.`,
            );
        }
        if (integrationProjection && !acpDescriptor) {
            throw new Error('projectIntegration() must return manifest.protocol.acp.');
        }
        if (acpDescriptor && acpDescriptor.jsonrpc !== '2.0') {
            throw new Error('projectIntegration().manifest.protocol.acp.jsonrpc must be 2.0.');
        }
        if (acpDescriptor && acpDescriptor.defaultVersion !== 1) {
            throw new Error('projectIntegration().manifest.protocol.acp.defaultVersion must be 1.');
        }
        this.acpV2Draft = options.acpV2Draft
            ?? acpDescriptor?.acpV2Draft
            ?? false;
        if (integrationProjection) {
            const { acpV2Draft: _acpV2Draft, ...stableDescriptor } = acpDescriptor!;
            this.integrationProjection = {
                ...integrationProjection,
                manifest: {
                    ...integrationProjection.manifest,
                    protocol: {
                        ...integrationProjection.manifest.protocol,
                        acp: this.acpV2Draft
                            ? { ...stableDescriptor, acpV2Draft: true }
                            : stableDescriptor as FoundryLocalAcpIntegrationProjection[
                                'manifest'
                            ]['protocol']['acp'],
                    },
                },
            };
        }

        for (const tool of options.tools ?? []) {
            if (!tool.name || tool.name.trim().length === 0) {
                throw new Error('ACP tool names must be non-empty strings.');
            }
            if (this.tools.has(tool.name)) {
                throw new Error(`Duplicate ACP tool name: ${tool.name}.`);
            }
            this.tools.set(tool.name, tool);
        }

        this.modelProvider = options.discoverModels
            ?? (options.manager ? () => this.discoverManagerModels(options.manager!, options.modelId) : undefined);

        if (options.createResponsesClient) {
            this.clientFactory = options.createResponsesClient;
        } else if (options.manager) {
            const manager = options.manager;
            this.clientFactory = async (session) => {
                if (!manager.isWebServiceRunning) {
                    throw new Error(
                        'Foundry Local web service is not running. Call manager.startWebService() before accepting ACP connections.',
                    );
                }
                const modelId = session.modelId ?? options.modelId;
                if (!modelId) {
                    throw new Error('No Foundry Local model is selected for this ACP session.');
                }
                return manager.createResponsesClient(modelId);
            };
        } else {
            throw new Error(
                'FoundryLocalAcpAgent requires either createResponsesClient or manager.',
            );
        }

        this.agentCapabilities = {
            loadSession: true,
            promptCapabilities: {
                embeddedContext: true,
            },
            sessionCapabilities: {
                list: {},
                delete: {},
                additionalDirectories: {},
                resume: {},
                close: {},
            },
            _meta: {
                [FOUNDRY_LOCAL_META_KEY]: this.buildIntegrationMetadata(),
            },
        };

        this._app = createAcpAgentApp({
            name: this.options.agentInfo?.name ?? DEFAULT_AGENT_NAME,
        })
            .onRequest(methods.agent.initialize, (ctx) => this.handleInitialize(ctx.params))
            .onRequest(methods.agent.session.new, (ctx) => this.handleNewSession(ctx.params))
            .onRequest(methods.agent.session.load, (ctx) => this.handleLoadSession(ctx.params, ctx.client))
            .onRequest(methods.agent.session.list, (ctx) => this.handleListSessions(ctx.params))
            .onRequest(methods.agent.session.delete, (ctx) => this.handleDeleteSession(ctx.params))
            .onRequest(methods.agent.session.resume, (ctx) => this.handleResumeSession(ctx.params))
            .onRequest(methods.agent.session.close, (ctx) => this.handleCloseSession(ctx.params))
            .onRequest(
                methods.agent.session.setConfigOption,
                (ctx) => this.handleSetConfigOption(ctx.params, ctx.client),
            )
            .onRequest(methods.agent.session.prompt, (ctx) => this.handlePrompt(ctx.params, ctx.client))
            .onNotification(methods.agent.session.cancel, (ctx) => {
                this.cancelSession(ctx.params.sessionId);
            });
    }

    /**
     * ACP agent application that can be connected to an ACP stream.
     */
    public get app(): AgentApp {
        return this._app;
    }

    /**
     * Returns stable-v1 connection details and models currently ready for ACP sessions.
     */
    public async getConnectionInfo(): Promise<FoundryLocalAcpConnectionInfo> {
        return {
            integrationId: FOUNDRY_LOCAL_ACP_INTEGRATION_ID,
            manifest: {
                protocol: {
                    acp: this.buildManifestDescriptor(),
                },
            },
            protocolVersion: 1,
            negotiation: {
                defaultVersion: 1,
                supportedVersions: [1],
            },
            transport: 'stdio',
            modelConfigId: MODEL_CONFIG_ID,
            models: await this.resolveModels(),
            acpV2Draft: this.acpV2Draft
                ? {
                    version: 2,
                    enabled: true,
                }
                : undefined,
        };
    }

    /**
     * Aborts any in-flight prompts and closes the bridge state.
     */
    public async close(): Promise<void> {
        for (const session of this.sessions.values()) {
            session.activeAbortController?.abort();
            session.closed = true;
        }
    }

    private handleInitialize(_params: InitializeRequest): InitializeResponse {
        return {
            protocolVersion: PROTOCOL_VERSION,
            agentCapabilities: this.agentCapabilities,
            agentInfo: {
                name: this.options.agentInfo?.name ?? DEFAULT_AGENT_NAME,
                version: this.options.agentInfo?.version ?? 'local',
            },
            _meta: this.buildProtocolMetadata(),
        };
    }

    private async handleNewSession(params: NewSessionRequest): Promise<NewSessionResponse> {
        this.assertSupportedMcpServers(params.mcpServers);
        this.assertAbsoluteSessionPaths(params.cwd, params.additionalDirectories);

        const now = new Date().toISOString();
        const sessionId = this.newSessionId();
        const models = await this.resolveModels();
        const modelId = this.selectInitialModel(models);
        const session: SessionRecord = {
            sessionId,
            cwd: params.cwd,
            additionalDirectories: [...(params.additionalDirectories ?? [])],
            mcpServers: [...params.mcpServers],
            models,
            modelId,
            updatedAt: now,
            responseIds: [],
            notifications: [],
            approvedTools: new Set(),
            deniedTools: new Set(),
            closed: false,
        };
        this.sessions.set(sessionId, session);
        return {
            sessionId,
            configOptions: this.toConfigOptions(session),
            _meta: this.buildSessionMetadata(session),
        };
    }

    private async handleLoadSession(
        params: LoadSessionRequest,
        client: AgentContext,
    ): Promise<LoadSessionResponse> {
        this.assertSupportedMcpServers(params.mcpServers);
        this.assertAbsoluteSessionPaths(params.cwd, params.additionalDirectories);
        const session = this.requireSession(params.sessionId);
        this.assertMatchingCwd(session, params.cwd);
        await this.refreshSessionModels(session);
        session.additionalDirectories = [...(params.additionalDirectories ?? [])];
        session.mcpServers = [...params.mcpServers];
        session.closed = false;

        for (const notification of session.notifications) {
            await client.notify(methods.client.session.update, notification);
        }

        return {
            configOptions: this.toConfigOptions(session),
            _meta: this.buildSessionMetadata(session),
        };
    }

    private async handleResumeSession(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
        if (params.mcpServers && params.mcpServers.length > 0) {
            this.assertSupportedMcpServers(params.mcpServers);
        }
        this.assertAbsoluteSessionPaths(params.cwd, params.additionalDirectories);
        const session = this.requireSession(params.sessionId);
        this.assertMatchingCwd(session, params.cwd);
        await this.refreshSessionModels(session);
        session.additionalDirectories = [...(params.additionalDirectories ?? [])];
        session.mcpServers = [...(params.mcpServers ?? session.mcpServers)];
        session.closed = false;
        return {
            configOptions: this.toConfigOptions(session),
            _meta: this.buildSessionMetadata(session),
        };
    }

    private async handleSetConfigOption(
        params: SetSessionConfigOptionRequest,
        client: AgentContext,
    ): Promise<SetSessionConfigOptionResponse> {
        const session = this.requireSession(params.sessionId);
        if (session.activeAbortController) {
            throw new Error('The model cannot be changed while a prompt is running.');
        }
        if (params.configId !== MODEL_CONFIG_ID || typeof params.value !== 'string') {
            throw new Error(`Unsupported ACP session configuration option: ${params.configId}.`);
        }

        await this.refreshSessionModels(session);
        const model = session.models.find((candidate) => candidate.id === params.value);
        if (!model) {
            throw new Error(`Model ${params.value} is not available for ACP inference.`);
        }

        session.modelId = model.id;
        session.previousResponseId = undefined;
        session.updatedAt = new Date().toISOString();
        const configOptions = this.toConfigOptions(session) ?? [];
        await this.emitSessionUpdate(session, client, {
            sessionUpdate: 'config_option_update',
            configOptions,
        });

        return {
            configOptions,
            _meta: this.buildSessionMetadata(session),
        };
    }

    private handleListSessions(params: ListSessionsRequest): ListSessionsResponse {
        const page = this.decodeCursor(params.cursor);
        const filtered = [...this.sessions.values()]
            .filter((session) => !params.cwd || session.cwd === params.cwd)
            .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

        const start = page * this.options.pageSize;
        const sessions = filtered.slice(start, start + this.options.pageSize).map((session) => this.toSessionInfo(session));
        const nextCursor = start + this.options.pageSize < filtered.length
            ? this.encodeCursor(page + 1)
            : undefined;

        return {
            sessions,
            nextCursor,
        };
    }

    private async handleDeleteSession(params: DeleteSessionRequest): Promise<DeleteSessionResponse> {
        const session = this.requireSession(params.sessionId);
        this.cancelSession(session.sessionId);
        await this.deleteStoredResponses(session);
        this.sessions.delete(session.sessionId);
        return {};
    }

    private handleCloseSession(params: CloseSessionRequest): CloseSessionResponse {
        const session = this.requireSession(params.sessionId);
        this.cancelSession(session.sessionId);
        session.closed = true;
        return {};
    }

    private async handlePrompt(
        params: PromptRequest,
        client: AgentContext,
    ): Promise<PromptResponse> {
        const session = this.requireSession(params.sessionId);
        if (session.closed) {
            throw new Error(`Session ${params.sessionId} is closed. Call session/resume or session/load first.`);
        }
        if (session.activeAbortController) {
            throw new Error(`Session ${params.sessionId} is already processing a prompt.`);
        }

        const now = new Date().toISOString();
        const title = session.title ?? this.deriveTitle(params.prompt);
        session.updatedAt = now;
        if (title && title !== session.title) {
            session.title = title;
            await this.emitSessionUpdate(session, client, {
                sessionUpdate: 'session_info_update',
                title,
                updatedAt: now,
            });
        } else {
            await this.emitSessionUpdate(session, client, {
                sessionUpdate: 'session_info_update',
                updatedAt: now,
            });
        }

        const userMessageId = this.newMessageId('user');
        for (const content of params.prompt) {
            await this.emitSessionUpdate(session, client, {
                sessionUpdate: 'user_message_chunk',
                messageId: userMessageId,
                content,
            });
        }

        const promptInput = this.serializePrompt(params.prompt);
        const assistantMessageId = this.newMessageId('assistant');
        const abortController = new AbortController();
        session.activeAbortController = abortController;

        try {
            const responsesClient = await this.clientFactory(session);
            responsesClient.settings.instructions = this.buildInstructions(session);
            responsesClient.settings.temperature = this.options.temperature;
            responsesClient.settings.topP = this.options.topP;
            responsesClient.settings.maxOutputTokens = this.options.maxOutputTokens;
            responsesClient.settings.store = true;
            responsesClient.settings.metadata = this.options.metadata;

            const tools = this.toResponsesTools();
            let input: string | ResponseInputItem[] = promptInput;
            let previousResponseId = session.previousResponseId;

            for (let round = 0; round < this.options.maxToolRounds; round += 1) {
                const result = await this.runModelRound(
                    session,
                    client,
                    responsesClient,
                    assistantMessageId,
                    input,
                    previousResponseId,
                    tools,
                    abortController.signal,
                );

                this.recordResponse(session, result.response);
                await this.emitUsage(session, client, result.response);

                if (!result.sawAssistantContent) {
                    await this.emitResponseOutputAsChunks(
                        session,
                        client,
                        assistantMessageId,
                        result.response,
                    );
                }

                if (result.functionCalls.length === 0) {
                    return {
                        stopReason: this.toStopReason(result.response, result.sawRefusal),
                    };
                }

                if (round + 1 >= this.options.maxToolRounds) {
                    throw new Error(
                        `Foundry Local exceeded the ${this.options.maxToolRounds}-round ACP tool-call limit.`,
                    );
                }

                input = await this.executeToolCalls(
                    session,
                    client,
                    result.functionCalls,
                    abortController,
                );
                previousResponseId = result.response.id;
            }

            throw new Error('Foundry Local ACP prompt loop ended unexpectedly.');
        } catch (error) {
            if (abortController.signal.aborted || this.isAbortError(error)) {
                session.updatedAt = new Date().toISOString();
                return { stopReason: 'cancelled' };
            }
            throw error;
        } finally {
            session.activeAbortController = undefined;
        }
    }

    private async runModelRound(
        session: SessionRecord,
        client: AgentContext,
        responsesClient: FoundryLocalAcpResponsesClient,
        assistantMessageId: string,
        input: string | ResponseInputItem[],
        previousResponseId: string | undefined,
        tools: FunctionToolDefinition[],
        signal: AbortSignal,
    ): Promise<ModelRoundResult> {
        let finalResponse: ResponseObject | null = null;
        let sawAssistantContent = false;
        let sawRefusal = false;
        let streamError: Error | null = null;
        let notifyChain = Promise.resolve();
        const pendingCalls = new Map<string, PendingToolCall>();

        const queueNotification = (update: SessionUpdate) => {
            notifyChain = notifyChain.then(() => this.emitSessionUpdate(session, client, update));
        };

        const announceToolCall = (pending: PendingToolCall) => {
            if (pending.announced) {
                return;
            }
            pending.announced = true;
            const tool = this.tools.get(pending.name);
            const rawInput = this.parseToolArguments(pending.arguments);
            queueNotification({
                sessionUpdate: 'tool_call',
                toolCallId: pending.callId,
                title: this.toolTitle(pending.name, tool),
                kind: tool?.kind ?? 'other',
                status: 'pending',
                rawInput,
                locations: this.toolLocations(session, rawInput),
                _meta: {
                    [FOUNDRY_LOCAL_META_KEY]: {
                        functionName: pending.name,
                    },
                },
            });
        };

        const upsertFunctionCall = (item: FunctionCallItem, itemId = item.id ?? item.call_id) => {
            const existing = pendingCalls.get(itemId);
            const pending = existing ?? {
                itemId,
                callId: item.call_id,
                name: item.name,
                arguments: item.arguments ?? '',
                announced: false,
            };
            pending.callId = item.call_id;
            pending.name = item.name;
            pending.arguments = item.arguments ?? pending.arguments;
            pendingCalls.set(itemId, pending);
            announceToolCall(pending);
            return pending;
        };

        await responsesClient.createStreaming(
            input,
            (event: StreamingEvent) => {
                switch (event.type) {
                    case 'response.output_text.delta':
                        sawAssistantContent = true;
                        if (event.delta.length > 0) {
                            queueNotification({
                                sessionUpdate: 'agent_message_chunk',
                                messageId: assistantMessageId,
                                content: {
                                    type: 'text',
                                    text: event.delta,
                                },
                            });
                        }
                        break;
                    case 'response.refusal.delta':
                        sawAssistantContent = true;
                        sawRefusal = true;
                        if (event.delta.length > 0) {
                            queueNotification({
                                sessionUpdate: 'agent_message_chunk',
                                messageId: assistantMessageId,
                                content: {
                                    type: 'text',
                                    text: event.delta,
                                },
                            });
                        }
                        break;
                    case 'response.output_item.added':
                    case 'response.output_item.done':
                        if (event.item.type === 'function_call') {
                            upsertFunctionCall(event.item, event.item_id);
                        }
                        break;
                    case 'response.function_call_arguments.delta': {
                        const pending = pendingCalls.get(event.item_id);
                        if (pending) {
                            pending.arguments += event.delta;
                            announceToolCall(pending);
                            queueNotification({
                                sessionUpdate: 'tool_call_update',
                                toolCallId: pending.callId,
                                rawInput: this.parseToolArguments(pending.arguments),
                            });
                        }
                        break;
                    }
                    case 'response.function_call_arguments.done': {
                        const existing = pendingCalls.get(event.item_id);
                        const pending = existing ?? {
                            itemId: event.item_id,
                            callId: event.item_id,
                            name: event.name,
                            arguments: '',
                            announced: false,
                        };
                        pending.name = event.name;
                        pending.arguments = event.arguments;
                        pendingCalls.set(event.item_id, pending);
                        if (existing) {
                            announceToolCall(pending);
                            queueNotification({
                                sessionUpdate: 'tool_call_update',
                                toolCallId: pending.callId,
                                status: 'in_progress',
                                rawInput: this.parseToolArguments(pending.arguments),
                            });
                        }
                        break;
                    }
                    case 'response.completed':
                    case 'response.incomplete':
                    case 'response.failed':
                        finalResponse = event.response;
                        break;
                    case 'error':
                        streamError = new Error(event.message ?? 'Unknown streaming error.');
                        break;
                    default:
                        break;
                }
            },
            {
                previous_response_id: previousResponseId,
                tools: tools.length > 0 ? tools : undefined,
                tool_choice: tools.length > 0 ? 'auto' : undefined,
                parallel_tool_calls: false,
            },
            { signal },
        );

        await notifyChain;

        if (streamError) {
            throw streamError;
        }
        if (!finalResponse) {
            throw new Error('Foundry Local streaming completed without a terminal response event.');
        }

        const response = finalResponse as ResponseObject;
        const functionCalls = response.output.filter(
            (item): item is FunctionCallItem => item.type === 'function_call',
        );

        for (const call of functionCalls) {
            const pending = upsertFunctionCall(call);
            await notifyChain;
            await this.emitSessionUpdate(session, client, {
                sessionUpdate: 'tool_call_update',
                toolCallId: call.call_id,
                status: 'in_progress',
                rawInput: this.parseToolArguments(call.arguments),
                locations: this.toolLocations(session, this.parseToolArguments(call.arguments)),
            });
            pending.announced = true;
        }

        return {
            response,
            functionCalls,
            sawAssistantContent,
            sawRefusal,
        };
    }

    private async executeToolCalls(
        session: SessionRecord,
        client: AgentContext,
        calls: FunctionCallItem[],
        abortController: AbortController,
    ): Promise<FunctionCallOutputItem[]> {
        const outputs: FunctionCallOutputItem[] = [];

        for (const call of calls) {
            if (abortController.signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }

            const tool = this.tools.get(call.name);
            const input = this.parseToolArguments(call.arguments);
            if (!tool) {
                outputs.push(await this.failToolCall(
                    session,
                    client,
                    call,
                    `No host tool named "${call.name}" is registered.`,
                ));
                continue;
            }

            const context: FoundryLocalAcpToolContext = {
                session,
                signal: abortController.signal,
            };

            if (await this.toolNeedsPermission(session, tool, input, context)) {
                const permission = await this.requestToolPermission(session, client, call, tool, input);
                if (permission === 'cancelled') {
                    abortController.abort();
                    throw new DOMException('Aborted', 'AbortError');
                }
                if (permission === 'reject') {
                    outputs.push(await this.failToolCall(
                        session,
                        client,
                        call,
                        `Permission was denied for tool "${call.name}".`,
                    ));
                    continue;
                }
            }

            try {
                const rawResult = await tool.execute(input, context);
                const result = this.normalizeToolResult(rawResult);
                await this.emitSessionUpdate(session, client, {
                    sessionUpdate: 'tool_call_update',
                    toolCallId: call.call_id,
                    status: 'completed',
                    content: this.toToolCallContent(result),
                    rawOutput: result.rawOutput ?? result.output,
                });
                outputs.push({
                    type: 'function_call_output',
                    call_id: call.call_id,
                    output: result.output,
                    status: 'completed',
                });
            } catch (error) {
                if (abortController.signal.aborted || this.isAbortError(error)) {
                    throw error;
                }
                outputs.push(await this.failToolCall(
                    session,
                    client,
                    call,
                    error instanceof Error ? error.message : String(error),
                ));
            }
        }

        return outputs;
    }

    private toResponsesTools(): FunctionToolDefinition[] {
        return [...this.tools.values()].map((tool) => ({
            type: 'function',
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
            strict: tool.strict,
        }));
    }

    private async toolNeedsPermission(
        session: SessionRecord,
        tool: FoundryLocalAcpTool,
        input: unknown,
        context: FoundryLocalAcpToolContext,
    ): Promise<boolean> {
        if (session.deniedTools.has(tool.name)) {
            return true;
        }
        if (session.approvedTools.has(tool.name)) {
            return false;
        }
        if (typeof tool.requiresPermission === 'function') {
            return await tool.requiresPermission(input, context);
        }
        return tool.requiresPermission === true;
    }

    private async requestToolPermission(
        session: SessionRecord,
        client: AgentContext,
        call: FunctionCallItem,
        tool: FoundryLocalAcpTool,
        input: unknown,
    ): Promise<'allow' | 'reject' | 'cancelled'> {
        if (session.deniedTools.has(tool.name)) {
            return 'reject';
        }

        const response = await client.request<
            RequestPermissionResponse,
            RequestPermissionRequest
        >(methods.client.session.requestPermission, {
            sessionId: session.sessionId,
            toolCall: {
                toolCallId: call.call_id,
                title: this.toolTitle(call.name, tool),
                kind: tool.kind ?? 'other',
                status: 'pending',
                rawInput: input,
                locations: this.toolLocations(session, input),
            },
            options: [
                {
                    optionId: 'allow_once',
                    name: 'Allow once',
                    kind: 'allow_once',
                },
                {
                    optionId: 'allow_always',
                    name: `Always allow ${call.name}`,
                    kind: 'allow_always',
                },
                {
                    optionId: 'reject_once',
                    name: 'Reject once',
                    kind: 'reject_once',
                },
                {
                    optionId: 'reject_always',
                    name: `Always reject ${call.name}`,
                    kind: 'reject_always',
                },
            ],
        });

        if (response.outcome.outcome === 'cancelled') {
            return 'cancelled';
        }
        if (response.outcome.optionId === 'allow_always') {
            session.approvedTools.add(tool.name);
            session.deniedTools.delete(tool.name);
            return 'allow';
        }
        if (response.outcome.optionId === 'reject_always') {
            session.deniedTools.add(tool.name);
            session.approvedTools.delete(tool.name);
            return 'reject';
        }
        return response.outcome.optionId === 'allow_once' ? 'allow' : 'reject';
    }

    private async failToolCall(
        session: SessionRecord,
        client: AgentContext,
        call: FunctionCallItem,
        message: string,
    ): Promise<FunctionCallOutputItem> {
        const rawOutput = { error: message };
        await this.emitSessionUpdate(session, client, {
            sessionUpdate: 'tool_call_update',
            toolCallId: call.call_id,
            status: 'failed',
            content: [{
                type: 'content',
                content: {
                    type: 'text',
                    text: message,
                },
            }],
            rawOutput,
        });
        return {
            type: 'function_call_output',
            call_id: call.call_id,
            output: JSON.stringify(rawOutput),
            status: 'completed',
        };
    }

    private normalizeToolResult(
        result: string | FoundryLocalAcpToolResult,
    ): FoundryLocalAcpToolResult {
        if (typeof result === 'string') {
            return {
                output: result,
                rawOutput: result,
            };
        }
        if (!result || typeof result.output !== 'string') {
            throw new Error('ACP tools must return a string or an object with a string output property.');
        }
        return result;
    }

    private toToolCallContent(result: FoundryLocalAcpToolResult): ToolCallContent[] {
        const content = result.content ?? [{
            type: 'text' as const,
            text: result.output,
        }];
        return content.map((item) => ({
            type: 'content' as const,
            content: item,
        }));
    }

    private parseToolArguments(value: string): unknown {
        if (value.trim().length === 0) {
            return {};
        }
        try {
            return JSON.parse(value);
        } catch {
            return value;
        }
    }

    private toolTitle(name: string, tool?: FoundryLocalAcpTool): string {
        return tool?.description?.trim() || `Run ${name}`;
    }

    private toolLocations(
        session: SessionRecord,
        input: unknown,
    ): Array<{ path: string }> | undefined {
        if (!input || typeof input !== 'object') {
            return undefined;
        }
        const candidate = input as Record<string, unknown>;
        const rawPaths = [candidate.path, candidate.file, candidate.destination]
            .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
        if (rawPaths.length === 0) {
            return undefined;
        }
        return [...new Set(rawPaths.map((value) =>
            path.isAbsolute(value) ? path.normalize(value) : path.resolve(session.cwd, value),
        ))].map((value) => ({ path: value }));
    }

    private recordResponse(session: SessionRecord, response: ResponseObject): void {
        session.previousResponseId = response.id;
        session.responseIds.push(response.id);
        session.updatedAt = this.toIsoTimestamp(response.completed_at) ?? new Date().toISOString();
    }

    private async emitUsage(
        session: SessionRecord,
        client: AgentContext,
        response: ResponseObject,
    ): Promise<void> {
        if (!response.usage) {
            return;
        }
        await this.emitSessionUpdate(session, client, {
            sessionUpdate: 'usage_update',
            used: response.usage.total_tokens,
            size: Math.max(
                response.usage.total_tokens,
                response.max_output_tokens ?? response.usage.total_tokens,
            ),
        });
    }

    private async emitResponseOutputAsChunks(
        session: SessionRecord,
        client: AgentContext,
        messageId: string,
        response: ResponseObject,
    ): Promise<void> {
        for (const item of response.output) {
            if (item.type !== 'message') {
                continue;
            }

            if (typeof item.content === 'string') {
                if (item.content.length > 0) {
                    await this.emitSessionUpdate(session, client, {
                        sessionUpdate: 'agent_message_chunk',
                        messageId,
                        content: {
                            type: 'text',
                            text: item.content,
                        },
                    });
                }
                continue;
            }

            for (const part of item.content) {
                if (part.type === 'output_text' && part.text.length > 0) {
                    await this.emitSessionUpdate(session, client, {
                        sessionUpdate: 'agent_message_chunk',
                        messageId,
                        content: {
                            type: 'text',
                            text: part.text,
                        },
                    });
                } else if (part.type === 'refusal' && part.refusal.length > 0) {
                    await this.emitSessionUpdate(session, client, {
                        sessionUpdate: 'agent_message_chunk',
                        messageId,
                        content: {
                            type: 'text',
                            text: part.refusal,
                        },
                    });
                }
            }
        }
    }

    private cancelSession(sessionId: string): void {
        const session = this.sessions.get(sessionId);
        session?.activeAbortController?.abort();
    }

    private async deleteStoredResponses(session: SessionRecord): Promise<void> {
        if (session.responseIds.length === 0) {
            return;
        }

        const responsesClient = await this.clientFactory(session);
        if (!responsesClient.delete) {
            return;
        }

        for (const responseId of session.responseIds) {
            await responsesClient.delete(responseId).catch(() => {});
        }
    }

    private async emitSessionUpdate(
        session: SessionRecord,
        client: AgentContext,
        update: SessionUpdate,
    ): Promise<void> {
        const notification: SessionNotification = {
            sessionId: session.sessionId,
            update,
        };
        session.notifications.push(notification);
        await client.notify(methods.client.session.update, notification);
    }

    private async discoverManagerModels(
        manager: NonNullable<FoundryLocalAcpAgentOptions['manager']>,
        defaultModelId?: string,
    ): Promise<FoundryLocalAcpModelInfo[]> {
        const loaded = await manager.catalog.getLoadedModels();
        const models: FoundryLocalAcpModelInfo[] = loaded.map((model) => ({
            id: model.id,
            name: model.info.displayName ?? model.alias,
            description: [
                model.info.publisher,
                model.info.task,
                model.info.modelType,
            ].filter((value): value is string => Boolean(value)).join(' | ') || undefined,
            supportsToolCalling: model.supportsToolCalling,
            metadata: {
                alias: model.alias,
                contextLength: model.contextLength,
                inputModalities: model.inputModalities,
                outputModalities: model.outputModalities,
            },
        }));

        if (defaultModelId && !models.some((model) => model.id === defaultModelId)) {
            models.unshift({
                id: defaultModelId,
                name: defaultModelId,
            });
        }
        return models;
    }

    private async resolveModels(): Promise<FoundryLocalAcpModelInfo[]> {
        const discovered = this.modelProvider
            ? await this.modelProvider()
            : this.options.modelId
                ? [{ id: this.options.modelId, name: this.options.modelId }]
                : [];
        const models = [...discovered];

        if (this.options.modelId && !models.some((model) => model.id === this.options.modelId)) {
            models.unshift({
                id: this.options.modelId,
                name: this.options.modelId,
            });
        }

        const unique = new Map<string, FoundryLocalAcpModelInfo>();
        for (const model of models) {
            if (!model.id || model.id.trim().length === 0) {
                throw new Error('ACP discovered model IDs must be non-empty strings.');
            }
            if (!model.name || model.name.trim().length === 0) {
                throw new Error(`ACP discovered model ${model.id} must have a non-empty name.`);
            }
            unique.set(model.id, {
                ...model,
                id: model.id.trim(),
                name: model.name.trim(),
            });
        }
        return [...unique.values()];
    }

    private selectInitialModel(models: FoundryLocalAcpModelInfo[]): string | undefined {
        const selected = this.options.modelId
            ? models.find((model) => model.id === this.options.modelId)
            : models[0];
        if (!selected && !this.options.createResponsesClient) {
            throw new Error(
                'No loaded Foundry Local models are available. Load a model before creating an ACP session.',
            );
        }
        return selected?.id;
    }

    private async refreshSessionModels(session: SessionRecord): Promise<void> {
        const models = await this.resolveModels();
        if (models.length === 0) {
            return;
        }
        session.models = models;
        if (!session.modelId || !models.some((model) => model.id === session.modelId)) {
            session.modelId = this.selectInitialModel(models);
            session.previousResponseId = undefined;
        }
    }

    private toConfigOptions(session: SessionRecord): SessionConfigOption[] | undefined {
        if (session.models.length === 0 || !session.modelId) {
            return undefined;
        }
        return [{
            type: 'select',
            id: MODEL_CONFIG_ID,
            name: 'Model',
            description: 'Loaded Foundry Local model used for this ACP session.',
            category: 'model',
            currentValue: session.modelId,
            options: session.models.map((model) => ({
                value: model.id,
                name: model.name,
                description: model.description,
                _meta: {
                    [FOUNDRY_LOCAL_META_KEY]: {
                        supportsToolCalling: model.supportsToolCalling,
                        metadata: model.metadata,
                    },
                },
            })),
        }];
    }

    private buildIntegrationMetadata(): Record<string, unknown> {
        return {
            identifier: FOUNDRY_LOCAL_ACP_INTEGRATION_ID,
            manifest: {
                protocol: {
                    acp: this.buildManifestDescriptor(),
                },
            },
            jsonrpc: '2.0',
            negotiation: {
                defaultVersion: 1,
                supportedVersions: [1],
            },
            projectIntegration: this.integrationProjection,
            capabilities: {
                session: {
                    list: {},
                    resume: {},
                    close: {},
                    prompt: {
                        embeddedContext: {},
                    },
                    configOptions: {
                        model: MODEL_CONFIG_ID,
                    },
                    toolCalls: {
                        updates: {},
                        permissionRequests: this.tools.size > 0 ? {} : null,
                    },
                },
            },
            ...(this.acpV2Draft
                ? {
                    acpV2Draft: {
                        protocolVersion: 2,
                        enabled: true,
                        metadataOnly: true,
                        capabilities: {
                            session: {
                                list: {},
                                resume: {},
                                close: {},
                                prompt: {
                                    embeddedContext: {},
                                },
                                configOptions: {
                                    model: MODEL_CONFIG_ID,
                                },
                                toolCalls: {
                                    updates: {},
                                    permissionRequests: this.tools.size > 0 ? {} : null,
                                },
                            },
                        },
                    },
                }
                : {}),
            transport: {
                stdio: {},
            },
            modelDiscovery: {
                configId: MODEL_CONFIG_ID,
            },
        };
    }

    private buildManifestDescriptor(): FoundryLocalAcpIntegrationProjection['manifest']['protocol']['acp'] {
        const projected = this.integrationProjection?.manifest.protocol.acp;
        return {
            ...projected,
            identifier: FOUNDRY_LOCAL_ACP_INTEGRATION_ID,
            jsonrpc: '2.0',
            defaultVersion: 1,
            protocolVersion: 1,
            ...(this.acpV2Draft ? { acpV2Draft: true } : {}),
        };
    }

    private buildProtocolMetadata(): Record<string, unknown> {
        return {
            [FOUNDRY_LOCAL_META_KEY]: this.buildIntegrationMetadata(),
        };
    }

    private buildSessionMetadata(session: SessionRecord): Record<string, unknown> {
        return {
            [FOUNDRY_LOCAL_META_KEY]: {
                identifier: FOUNDRY_LOCAL_ACP_INTEGRATION_ID,
                manifest: {
                    protocol: {
                        acp: this.buildManifestDescriptor(),
                    },
                },
                selectedModel: session.models.find((model) => model.id === session.modelId) ?? null,
                modelConfigId: MODEL_CONFIG_ID,
                projectIntegration: this.integrationProjection,
                ...(this.acpV2Draft
                    ? {
                        acpV2Draft: {
                            protocolVersion: 2,
                            enabled: true,
                            metadataOnly: true,
                        },
                    }
                    : {}),
            },
        };
    }

    private toSessionInfo(session: SessionRecord): SessionInfo {
        return {
            sessionId: session.sessionId,
            cwd: session.cwd,
            additionalDirectories: session.additionalDirectories.length > 0
                ? [...session.additionalDirectories]
                : undefined,
            title: session.title,
            updatedAt: session.updatedAt,
            _meta: this.buildSessionMetadata(session),
        };
    }

    private requireSession(sessionId: string): SessionRecord {
        const session = this.sessions.get(sessionId);
        if (!session) {
            throw new Error(`Session ${sessionId} was not found.`);
        }
        return session;
    }

    private assertMatchingCwd(session: SessionRecord, cwd: string): void {
        if (session.cwd !== cwd) {
            throw new Error(
                `Session ${session.sessionId} was created for ${session.cwd}, but ${cwd} was requested.`,
            );
        }
    }

    private assertAbsoluteSessionPaths(
        cwd: string,
        additionalDirectories?: string[] | null,
    ): void {
        if (!path.isAbsolute(cwd)) {
            throw new Error(`ACP session cwd must be an absolute path: ${cwd}.`);
        }
        for (const directory of additionalDirectories ?? []) {
            if (!path.isAbsolute(directory)) {
                throw new Error(`ACP additional directory must be an absolute path: ${directory}.`);
            }
        }
    }

    private assertSupportedMcpServers(mcpServers: NewSessionRequest['mcpServers']): void {
        if (mcpServers.length > 0) {
            throw new Error(
                'FoundryLocalAcpAgent does not host MCP servers. Start sessions with an empty mcpServers array.',
            );
        }
    }

    private serializePrompt(prompt: ContentBlock[]): string {
        if (prompt.length === 1 && prompt[0].type === 'text') {
            return prompt[0].text;
        }

        const parts = prompt.map((content, index) => this.serializeContentBlock(content, index + 1));
        return parts.join('\n\n');
    }

    private serializeContentBlock(content: ContentBlock, index: number): string {
        switch (content.type) {
            case 'text':
                return `Prompt block ${index} (text):\n${content.text}`;
            case 'resource_link':
                return [
                    `Prompt block ${index} (resource link):`,
                    `Name: ${content.name}`,
                    `URI: ${content.uri}`,
                    content.description ? `Description: ${content.description}` : undefined,
                ].filter((line): line is string => Boolean(line)).join('\n');
            case 'resource':
                if ('text' in content.resource) {
                    const mimeType = content.resource.mimeType ? ` (${content.resource.mimeType})` : '';
                    return [
                        `Prompt block ${index} (embedded resource${mimeType}):`,
                        `URI: ${content.resource.uri}`,
                        'Content:',
                        content.resource.text,
                    ].join('\n');
                }
                return [
                    `Prompt block ${index} (embedded binary resource):`,
                    `URI: ${content.resource.uri}`,
                    content.resource.mimeType ? `MIME type: ${content.resource.mimeType}` : undefined,
                    `Base64 bytes: ${content.resource.blob.length} characters`,
                ].filter((line): line is string => Boolean(line)).join('\n');
            case 'image':
                return [
                    `Prompt block ${index} (image):`,
                    `MIME type: ${content.mimeType}`,
                    content.uri ? `URI: ${content.uri}` : undefined,
                    `Base64 bytes: ${content.data.length} characters`,
                ].filter((line): line is string => Boolean(line)).join('\n');
            case 'audio':
                return [
                    `Prompt block ${index} (audio):`,
                    `MIME type: ${content.mimeType}`,
                    `Base64 bytes: ${content.data.length} characters`,
                ].join('\n');
            default:
                return `Prompt block ${index}: unsupported ACP content type`;
        }
    }

    private buildInstructions(session: FoundryLocalAcpSession): string | undefined {
        const parts = [
            this.options.instructions?.trim(),
            `You are serving a user through the Agent Client Protocol from the workspace root ${session.cwd}.`,
            session.additionalDirectories.length > 0
                ? `Additional workspace roots:\n- ${session.additionalDirectories.join('\n- ')}`
                : undefined,
            'Treat embedded resource contents as authoritative context. If only resource links are supplied, reason only from the provided metadata.',
        ].filter((part): part is string => Boolean(part && part.trim()));

        if (parts.length === 0) {
            return undefined;
        }

        return parts.join('\n\n');
    }

    private deriveTitle(prompt: ContentBlock[]): string | undefined {
        const firstText = prompt.find((content) => content.type === 'text');
        if (!firstText) {
            return undefined;
        }
        const normalized = firstText.text.replace(/\s+/g, ' ').trim();
        if (normalized.length === 0) {
            return undefined;
        }
        return normalized.length > 72 ? `${normalized.slice(0, 69)}...` : normalized;
    }

    private toStopReason(response: ResponseObject, sawRefusal: boolean): PromptResponse['stopReason'] {
        if (response.status === 'cancelled') {
            return 'cancelled';
        }
        if (response.status === 'incomplete' && response.incomplete_details?.reason === 'max_output_tokens') {
            return 'max_tokens';
        }
        if (sawRefusal || this.hasRefusalOutput(response)) {
            return 'refusal';
        }
        return 'end_turn';
    }

    private hasRefusalOutput(response: ResponseObject): boolean {
        return response.output.some((item) =>
            item.type === 'message'
            && Array.isArray(item.content)
            && item.content.some((part) => part.type === 'refusal'),
        );
    }

    private encodeCursor(page: number): string {
        return Buffer.from(JSON.stringify({ page }), 'utf8').toString('base64url');
    }

    private decodeCursor(cursor?: string | null): number {
        if (!cursor) {
            return 0;
        }

        try {
            const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { page?: number };
            if (typeof decoded.page !== 'number' || !Number.isInteger(decoded.page) || decoded.page < 0) {
                throw new Error('Invalid page value.');
            }
            return decoded.page;
        } catch (error) {
            throw new Error(
                `Invalid session/list cursor: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }

    private toIsoTimestamp(unixSeconds?: number | null): string | undefined {
        if (typeof unixSeconds !== 'number') {
            return undefined;
        }
        return new Date(unixSeconds * 1000).toISOString();
    }

    private newSessionId(): string {
        return `sess_${crypto.randomUUID()}`;
    }

    private newMessageId(prefix: 'user' | 'assistant'): string {
        return `msg_${prefix}_${crypto.randomUUID()}`;
    }

    private isAbortError(error: unknown): boolean {
        return error instanceof Error
            && (error.name === 'AbortError' || error.message.includes('aborted'));
    }
}
