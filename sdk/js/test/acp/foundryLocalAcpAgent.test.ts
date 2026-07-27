import { describe, it } from 'mocha';
import { expect } from 'chai';
import {
    PROTOCOL_VERSION,
    client as createAcpClient,
    methods,
    type SessionNotification,
} from '@agentclientprotocol/sdk';

import {
    FoundryLocalAcpAgent,
    type FoundryLocalAcpResponsesClient,
    type FoundryLocalAcpResponsesClientFactory,
} from '../../src/index.js';
import type {
    ResponseCreateParams,
    ResponseInputItem,
    ResponseObject,
    StreamingEvent,
} from '../../src/types.js';

function createResponse(overrides: Partial<ResponseObject> = {}): ResponseObject {
    return {
        id: 'resp_1',
        object: 'response',
        created_at: 1,
        status: 'completed',
        model: 'test-model',
        output: [
            {
                type: 'message',
                role: 'assistant',
                content: [
                    {
                        type: 'output_text',
                        text: 'Hello from Foundry Local ACP.',
                    },
                ],
            },
        ],
        tools: [],
        tool_choice: 'auto',
        truncation: 'disabled',
        parallel_tool_calls: false,
        text: {},
        top_p: 1,
        temperature: 0,
        presence_penalty: 0,
        frequency_penalty: 0,
        store: true,
        usage: {
            input_tokens: 12,
            output_tokens: 8,
            total_tokens: 20,
        },
        ...overrides,
    };
}

function createClientFactory(
    handler: (
        input: string | ResponseInputItem[],
        callback: (event: StreamingEvent) => void,
        requestOptions?: { signal?: AbortSignal },
        client?: FoundryLocalAcpResponsesClient,
        options?: Partial<ResponseCreateParams>,
    ) => Promise<void>,
): FoundryLocalAcpResponsesClientFactory {
    return async () => {
        const client: FoundryLocalAcpResponsesClient = {
            settings: {},
            async createStreaming(input, callback, options, requestOptions) {
                await handler(input, callback, requestOptions, client, options);
            },
        };
        return client;
    };
}

describe('FoundryLocalAcpAgent', () => {
    it('initializes and streams prompt updates through ACP', async () => {
        const notifications: SessionNotification[] = [];
        let streamedInput = '';

        const agent = new FoundryLocalAcpAgent({
            createResponsesClient: createClientFactory(async (input, callback) => {
                expect(input).to.be.a('string');
                streamedInput = input as string;
                callback({
                    type: 'response.output_text.delta',
                    item_id: 'item_1',
                    output_index: 0,
                    content_index: 0,
                    delta: 'Hello ',
                    sequence_number: 1,
                });
                callback({
                    type: 'response.output_text.delta',
                    item_id: 'item_1',
                    output_index: 0,
                    content_index: 0,
                    delta: 'ACP!',
                    sequence_number: 2,
                });
                callback({
                    type: 'response.completed',
                    response: createResponse({
                        id: 'resp_streamed',
                        completed_at: 5,
                        output: [
                            {
                                type: 'message',
                                role: 'assistant',
                                content: [
                                    { type: 'output_text', text: 'Hello ACP!' },
                                ],
                            },
                        ],
                    }),
                    sequence_number: 3,
                });
            }),
            instructions: 'Be helpful.',
            temperature: 0.2,
            maxOutputTokens: 256,
        });

        const stopReason = await createAcpClient({ name: 'test-client' })
            .onNotification(methods.client.session.update, (ctx) => {
                notifications.push(ctx.params);
            })
            .connectWith(agent.app, async (ctx) => {
                const init = await ctx.request(methods.agent.initialize, {
                    protocolVersion: PROTOCOL_VERSION,
                    clientCapabilities: {},
                });
                expect(init.protocolVersion).to.equal(PROTOCOL_VERSION);
                expect(init.agentCapabilities?.loadSession).to.equal(true);
                expect(init.agentCapabilities?.sessionCapabilities?.list).to.deep.equal({});
                expect(init.agentCapabilities?.sessionCapabilities?.resume).to.deep.equal({});

                const created = await ctx.request(methods.agent.session.new, {
                    cwd: 'C:\\repo',
                    additionalDirectories: ['C:\\repo\\docs'],
                    mcpServers: [],
                });

                const response = await ctx.request(methods.agent.session.prompt, {
                    sessionId: created.sessionId,
                    prompt: [{ type: 'text', text: 'Explain the current workspace.' }],
                });

                return response.stopReason;
            });

        expect(stopReason).to.equal('end_turn');
        expect(streamedInput).to.equal('Explain the current workspace.');
        expect(notifications.map((item) => item.update.sessionUpdate)).to.deep.equal([
            'session_info_update',
            'user_message_chunk',
            'agent_message_chunk',
            'agent_message_chunk',
            'usage_update',
        ]);
        const infoUpdate = notifications[0].update;
        expect(infoUpdate.sessionUpdate).to.equal('session_info_update');
        if (infoUpdate.sessionUpdate === 'session_info_update') {
            expect(infoUpdate.title).to.equal('Explain the current workspace.');
        }
    });

    it('replays loaded sessions and resumes without replay', async () => {
        const notifications: SessionNotification[] = [];
        let sessionId = '';

        const agent = new FoundryLocalAcpAgent({
            createResponsesClient: createClientFactory(async (_input, callback) => {
                callback({
                    type: 'response.completed',
                    response: createResponse({
                        id: 'resp_replay',
                        completed_at: 7,
                    }),
                    sequence_number: 1,
                });
            }),
            pageSize: 2,
        });

        await createAcpClient({ name: 'replay-client' })
            .onNotification(methods.client.session.update, (ctx) => {
                notifications.push(ctx.params);
            })
            .connectWith(agent.app, async (ctx) => {
                await ctx.request(methods.agent.initialize, {
                    protocolVersion: PROTOCOL_VERSION,
                    clientCapabilities: {},
                });

                const created = await ctx.request(methods.agent.session.new, {
                    cwd: 'C:\\repo',
                    mcpServers: [],
                });
                sessionId = created.sessionId;

                await ctx.request(methods.agent.session.prompt, {
                    sessionId,
                    prompt: [{ type: 'text', text: 'Persist this session.' }],
                });

                const firstPassCount = notifications.length;
                expect(firstPassCount).to.be.greaterThan(0);

                notifications.length = 0;
                await ctx.request(methods.agent.session.load, {
                    sessionId,
                    cwd: 'C:\\repo',
                    additionalDirectories: [],
                    mcpServers: [],
                });
                expect(notifications.length).to.equal(firstPassCount);

                notifications.length = 0;
                await ctx.request(methods.agent.session.resume, {
                    sessionId,
                    cwd: 'C:\\repo',
                    additionalDirectories: [],
                    mcpServers: [],
                });
                expect(notifications.length).to.equal(0);

                const firstPage = await ctx.request(methods.agent.session.list, {});
                expect(firstPage.sessions).to.have.length(1);
                expect(firstPage.sessions[0]?.sessionId).to.equal(sessionId);
            });

        expect(sessionId).to.match(/^sess_/);
    });

    it('paginates listed sessions and deletes them cleanly', async () => {
        const agent = new FoundryLocalAcpAgent({
            createResponsesClient: createClientFactory(async (_input, callback) => {
                callback({
                    type: 'response.completed',
                    response: createResponse({
                        id: `resp_${crypto.randomUUID()}`,
                        completed_at: 10,
                    }),
                    sequence_number: 1,
                });
            }),
            pageSize: 2,
        });

        await createAcpClient({ name: 'list-client' })
            .connectWith(agent.app, async (ctx) => {
                await ctx.request(methods.agent.initialize, {
                    protocolVersion: PROTOCOL_VERSION,
                    clientCapabilities: {},
                });

                const sessions: string[] = [];
                for (const cwd of ['C:\\repo-a', 'C:\\repo-b', 'C:\\repo-c']) {
                    const created = await ctx.request(methods.agent.session.new, {
                        cwd,
                        mcpServers: [],
                    });
                    sessions.push(created.sessionId);
                }

                const firstPage = await ctx.request(methods.agent.session.list, {});
                expect(firstPage.sessions).to.have.length(2);
                expect(firstPage.nextCursor).to.be.a('string');

                const secondPage = await ctx.request(methods.agent.session.list, {
                    cursor: firstPage.nextCursor!,
                });
                expect(secondPage.sessions).to.have.length(1);
                expect(secondPage.nextCursor).to.be.undefined;

                await ctx.request(methods.agent.session.delete, {
                    sessionId: sessions[1],
                });

                const afterDelete = await ctx.request(methods.agent.session.list, {});
                expect(afterDelete.sessions.some((session) => session.sessionId === sessions[1])).to.equal(false);
            });
    });

    it('cancels an in-flight prompt via session/cancel', async () => {
        let receivedSignal: AbortSignal | undefined;
        let resolveSessionId: ((value: string) => void) | undefined;
        let resolvePromptStarted: (() => void) | undefined;
        const sessionIdPromise = new Promise<string>((resolve) => {
            resolveSessionId = resolve;
        });
        const promptStartedPromise = new Promise<void>((resolve) => {
            resolvePromptStarted = resolve;
        });

        const agent = new FoundryLocalAcpAgent({
            createResponsesClient: createClientFactory(async (_input, _callback, requestOptions) => {
                receivedSignal = requestOptions?.signal;
                resolvePromptStarted?.();
                await new Promise<void>((resolve, reject) => {
                    requestOptions?.signal?.addEventListener('abort', () => {
                        reject(new DOMException('Aborted', 'AbortError'));
                    });
                    if (requestOptions?.signal?.aborted) {
                        reject(new DOMException('Aborted', 'AbortError'));
                    }
                });
            }),
        });

        const promptClient = createAcpClient({ name: 'cancel-client-prompt' })
            .connectWith(agent.app, async (ctx) => {
                await ctx.request(methods.agent.initialize, {
                    protocolVersion: PROTOCOL_VERSION,
                    clientCapabilities: {},
                });

                const created = await ctx.request(methods.agent.session.new, {
                    cwd: 'C:\\repo',
                    mcpServers: [],
                });
                resolveSessionId?.(created.sessionId);

                const result = await ctx.request(methods.agent.session.prompt, {
                    sessionId: created.sessionId,
                    prompt: [{ type: 'text', text: 'This request should be cancelled.' }],
                });
                return result.stopReason;
            });

        const cancelClient = createAcpClient({ name: 'cancel-client-control' })
            .connectWith(agent.app, async (ctx) => {
                await ctx.request(methods.agent.initialize, {
                    protocolVersion: PROTOCOL_VERSION,
                    clientCapabilities: {},
                });

                const sessionId = await sessionIdPromise;
                await promptStartedPromise;
                await ctx.notify(methods.agent.session.cancel, {
                    sessionId,
                });
            });

        const [stopReason] = await Promise.all([promptClient, cancelClient]);

        expect(stopReason).to.equal('cancelled');
        expect(receivedSignal).to.not.equal(undefined);
        expect(receivedSignal?.aborted).to.equal(true);
    });

    it('consumes projectIntegration, negotiates v1, discovers models, and switches model config', async () => {
        let selectedModel = '';
        const projection = {
            manifest: {
                protocol: {
                    acp: {
                        identifier: 'acp-integration/v1' as const,
                        jsonrpc: '2.0' as const,
                        defaultVersion: 1 as const,
                        protocolVersion: 1 as const,
                        acpV2Draft: false,
                        capabilities: {
                            messages: true,
                            projections: true,
                        },
                    },
                },
            },
            metadata: {
                source: '3dkg-acp',
            },
        };
        const agent = new FoundryLocalAcpAgent({
            modelId: 'model-a',
            projectIntegration: () => projection,
            discoverModels: () => [
                {
                    id: 'model-a',
                    name: 'Model A',
                    supportsToolCalling: false,
                },
                {
                    id: 'model-b',
                    name: 'Model B',
                    supportsToolCalling: true,
                },
            ],
            createResponsesClient: async (session) => {
                selectedModel = session.modelId ?? '';
                return {
                    settings: {},
                    async createStreaming(_input, callback) {
                        callback({
                            type: 'response.completed',
                            response: createResponse({
                                id: 'resp_model',
                                model: selectedModel,
                                completed_at: 12,
                            }),
                            sequence_number: 1,
                        });
                    },
                };
            },
        });

        const connectionInfo = await agent.getConnectionInfo();
        expect(connectionInfo).to.deep.include({
            integrationId: 'acp-integration/v1',
            protocolVersion: 1,
            transport: 'stdio',
            modelConfigId: 'foundry-local.model',
        });
        expect(connectionInfo.models.map((model) => model.id)).to.deep.equal(['model-a', 'model-b']);
        expect(connectionInfo.negotiation).to.deep.equal({
            defaultVersion: 1,
            supportedVersions: [1],
        });
        expect(connectionInfo.manifest.protocol.acp).to.deep.include({
            identifier: 'acp-integration/v1',
            jsonrpc: '2.0',
            defaultVersion: 1,
            protocolVersion: 1,
        });
        expect(connectionInfo.acpV2Draft).to.equal(undefined);

        await createAcpClient({ name: 'model-client' })
            .connectWith(agent.app, async (ctx) => {
                const init = await ctx.request(methods.agent.initialize, {
                    protocolVersion: PROTOCOL_VERSION,
                    clientCapabilities: {},
                });
                const metadata = init.agentCapabilities?._meta?.['acp-integration/v1'] as {
                    identifier?: string;
                    negotiation?: { defaultVersion?: number; supportedVersions?: number[] };
                    projectIntegration?: typeof projection;
                    acpV2Draft?: unknown;
                };
                expect(metadata.identifier).to.equal('acp-integration/v1');
                expect(metadata.projectIntegration).to.deep.equal({
                    manifest: {
                        protocol: {
                            acp: {
                                identifier: 'acp-integration/v1',
                                jsonrpc: '2.0',
                                defaultVersion: 1,
                                protocolVersion: 1,
                                capabilities: projection.manifest.protocol.acp.capabilities,
                            },
                        },
                    },
                    metadata: projection.metadata,
                });
                expect(metadata.negotiation).to.deep.equal({
                    defaultVersion: 1,
                    supportedVersions: [1],
                });
                expect(metadata.acpV2Draft).to.equal(undefined);

                const created = await ctx.request(methods.agent.session.new, {
                    cwd: 'C:\\repo',
                    mcpServers: [],
                });
                expect(created.configOptions?.[0]).to.deep.include({
                    id: 'foundry-local.model',
                    category: 'model',
                    currentValue: 'model-a',
                });

                const changed = await ctx.request(methods.agent.session.setConfigOption, {
                    sessionId: created.sessionId,
                    configId: 'foundry-local.model',
                    value: 'model-b',
                });
                expect(changed.configOptions[0]).to.deep.include({
                    currentValue: 'model-b',
                });

                await ctx.request(methods.agent.session.prompt, {
                    sessionId: created.sessionId,
                    prompt: [{ type: 'text', text: 'Use the selected model.' }],
                });
            });

        expect(selectedModel).to.equal('model-b');
    });

    it('advertises v2 draft metadata only when acpV2Draft is enabled', async () => {
        const agent = new FoundryLocalAcpAgent({
            acpV2Draft: true,
            projectIntegration: {
                manifest: {
                    protocol: {
                        acp: {
                            identifier: 'acp-integration/v1',
                            jsonrpc: '2.0',
                            defaultVersion: 1,
                            protocolVersion: 1,
                        },
                    },
                },
            },
            createResponsesClient: createClientFactory(async (_input, callback) => {
                callback({
                    type: 'response.completed',
                    response: createResponse({
                        id: 'resp_v2_metadata',
                        completed_at: 13,
                    }),
                    sequence_number: 1,
                });
            }),
        });

        const connectionInfo = await agent.getConnectionInfo();
        expect(connectionInfo.acpV2Draft).to.deep.equal({
            version: 2,
            enabled: true,
        });

        await createAcpClient({ name: 'v2-metadata-client' })
            .connectWith(agent.app, async (ctx) => {
                const init = await ctx.request(methods.agent.initialize, {
                    protocolVersion: PROTOCOL_VERSION,
                    clientCapabilities: {},
                });
                const metadata = init.agentCapabilities?._meta?.['acp-integration/v1'] as {
                    negotiation?: { defaultVersion?: number; supportedVersions?: number[] };
                    acpV2Draft?: { protocolVersion?: number; enabled?: boolean; metadataOnly?: boolean };
                };
                expect(metadata.negotiation).to.deep.equal({
                    defaultVersion: 1,
                    supportedVersions: [1],
                });
                expect(metadata.acpV2Draft).to.deep.include({
                    protocolVersion: 2,
                    enabled: true,
                    metadataOnly: true,
                });
            });
    });

    it('rejects projectIntegration projections with a mismatched identifier', () => {
        expect(() => new FoundryLocalAcpAgent({
            projectIntegration: {
                manifest: {
                    protocol: {
                        acp: {
                            identifier: 'other-integration/v1',
                            jsonrpc: '2.0',
                            defaultVersion: 1,
                        },
                    },
                },
            } as any,
            createResponsesClient: createClientFactory(async () => {}),
        })).to.throw(
            'projectIntegration().manifest.protocol.acp must use identifier acp-integration/v1.',
        );
    });

    it('requires absolute workspace paths in ACP session requests', async () => {
        const agent = new FoundryLocalAcpAgent({
            createResponsesClient: createClientFactory(async () => {}),
        });

        await createAcpClient({ name: 'absolute-path-client' })
            .connectWith(agent.app, async (ctx) => {
                await ctx.request(methods.agent.initialize, {
                    protocolVersion: PROTOCOL_VERSION,
                    clientCapabilities: {},
                });

                let error: unknown;
                try {
                    await ctx.request(methods.agent.session.new, {
                        cwd: 'relative\\repo',
                        mcpServers: [],
                    });
                } catch (caught) {
                    error = caught;
                }
                expect(error).to.be.instanceOf(Error);
                expect((error as Error).message).to.equal('Internal error');
            });
    });

    it('maps streamed function calls, permissions, tool results, and continuation responses', async () => {
        const notifications: SessionNotification[] = [];
        const requests: Array<{
            input: string | ResponseInputItem[];
            options?: Partial<ResponseCreateParams>;
        }> = [];
        let executedInput: unknown;

        const agent = new FoundryLocalAcpAgent({
            createResponsesClient: createClientFactory(async (input, callback, _request, _client, options) => {
                requests.push({ input, options });
                if (requests.length === 1) {
                    callback({
                        type: 'response.output_item.added',
                        item_id: 'item_weather',
                        output_index: 0,
                        item: {
                            type: 'function_call',
                            call_id: 'call_weather',
                            name: 'get_weather',
                            arguments: '',
                        },
                        sequence_number: 1,
                    });
                    callback({
                        type: 'response.function_call_arguments.delta',
                        item_id: 'item_weather',
                        output_index: 0,
                        delta: '{"city":"Seattle"}',
                        sequence_number: 2,
                    });
                    callback({
                        type: 'response.function_call_arguments.done',
                        item_id: 'item_weather',
                        output_index: 0,
                        arguments: '{"city":"Seattle"}',
                        name: 'get_weather',
                        sequence_number: 3,
                    });
                    callback({
                        type: 'response.completed',
                        response: createResponse({
                            id: 'resp_tool_call',
                            completed_at: 20,
                            output: [{
                                type: 'function_call',
                                call_id: 'call_weather',
                                name: 'get_weather',
                                arguments: '{"city":"Seattle"}',
                            }],
                        }),
                        sequence_number: 4,
                    });
                    return;
                }

                callback({
                    type: 'response.output_text.delta',
                    item_id: 'item_answer',
                    output_index: 0,
                    content_index: 0,
                    delta: 'Seattle is 62 F.',
                    sequence_number: 1,
                });
                callback({
                    type: 'response.completed',
                    response: createResponse({
                        id: 'resp_tool_answer',
                        previous_response_id: 'resp_tool_call',
                        completed_at: 21,
                        output: [{
                            type: 'message',
                            role: 'assistant',
                            content: [{ type: 'output_text', text: 'Seattle is 62 F.' }],
                        }],
                    }),
                    sequence_number: 2,
                });
            }),
            tools: [{
                name: 'get_weather',
                description: 'Get weather for a city',
                parameters: {
                    type: 'object',
                    properties: {
                        city: { type: 'string' },
                    },
                    required: ['city'],
                },
                kind: 'fetch',
                requiresPermission: true,
                execute(input) {
                    executedInput = input;
                    return {
                        output: JSON.stringify({ temperatureF: 62 }),
                        rawOutput: { temperatureF: 62 },
                    };
                },
            }],
        });

        const stopReason = await createAcpClient({ name: 'tool-client' })
            .onRequest(methods.client.session.requestPermission, (ctx) => {
                expect(ctx.params.toolCall.toolCallId).to.equal('call_weather');
                return {
                    outcome: {
                        outcome: 'selected',
                        optionId: 'allow_once',
                    },
                };
            })
            .onNotification(methods.client.session.update, (ctx) => {
                notifications.push(ctx.params);
            })
            .connectWith(agent.app, async (ctx) => {
                await ctx.request(methods.agent.initialize, {
                    protocolVersion: PROTOCOL_VERSION,
                    clientCapabilities: {},
                });
                const created = await ctx.request(methods.agent.session.new, {
                    cwd: 'C:\\repo',
                    mcpServers: [],
                });
                return (await ctx.request(methods.agent.session.prompt, {
                    sessionId: created.sessionId,
                    prompt: [{ type: 'text', text: 'What is the weather?' }],
                })).stopReason;
            });

        expect(stopReason).to.equal('end_turn');
        expect(executedInput).to.deep.equal({ city: 'Seattle' });
        expect(requests).to.have.length(2);
        expect(requests[0].options?.tools?.[0]?.name).to.equal('get_weather');
        expect(requests[1].options?.previous_response_id).to.equal('resp_tool_call');
        expect(requests[1].input).to.deep.equal([{
            type: 'function_call_output',
            call_id: 'call_weather',
            output: JSON.stringify({ temperatureF: 62 }),
            status: 'completed',
        }]);

        const updates = notifications.map((notification) => notification.update);
        expect(updates.some((update) =>
            update.sessionUpdate === 'tool_call'
            && update.toolCallId === 'call_weather'
            && update.kind === 'fetch',
        )).to.equal(true);
        expect(updates.some((update) =>
            update.sessionUpdate === 'tool_call_update'
            && update.toolCallId === 'call_weather'
            && update.status === 'completed',
        )).to.equal(true);
        expect(updates.some((update) =>
            update.sessionUpdate === 'agent_message_chunk'
            && update.content.type === 'text'
            && update.content.text === 'Seattle is 62 F.',
        )).to.equal(true);
    });
});
