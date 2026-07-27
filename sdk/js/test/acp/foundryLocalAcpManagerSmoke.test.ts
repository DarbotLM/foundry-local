import { describe, it, before, after } from 'mocha';
import { expect } from 'chai';
import {
    PROTOCOL_VERSION,
    client as createAcpClient,
    methods,
} from '@agentclientprotocol/sdk';

import {
    FOUNDRY_LOCAL_ACP_INTEGRATION_ID,
    FoundryLocalAcpAgent,
} from '../../src/index.js';
import { getTestManager } from '../testUtils.js';

const SMOKE_MODEL_ID = 'foundry-local-acp-smoke-model';

describe('FoundryLocalAcpAgent manager-backed smoke', function() {
    let startedWebService = false;
    let agent: FoundryLocalAcpAgent;
    let manager: ReturnType<typeof getTestManager>;

    before(function() {
        this.timeout(30000);
        manager = getTestManager();

        if (!manager.isWebServiceRunning) {
            manager.startWebService();
            startedWebService = true;
        }

        expect(manager.urls.length).to.be.greaterThan(0);

        agent = new FoundryLocalAcpAgent({
            manager,
            modelId: SMOKE_MODEL_ID,
            projectIntegration: {
                manifest: {
                    protocol: {
                        acp: {
                            identifier: FOUNDRY_LOCAL_ACP_INTEGRATION_ID,
                            jsonrpc: '2.0',
                            defaultVersion: 1,
                            protocolVersion: 1,
                        },
                    },
                },
            },
            agentInfo: {
                name: 'foundry-local-acp-smoke',
            },
        });
    });

    after(async function() {
        await agent?.close();

        if (startedWebService) {
            try {
                manager.stopWebService();
            } catch {
                // ignore cleanup failures
            }
        }
    });

    it('launches initialize and session/new through a real FoundryLocalManager', async function() {
        this.timeout(30000);

        const connectionInfo = await agent.getConnectionInfo();
        expect(connectionInfo).to.deep.include({
            integrationId: FOUNDRY_LOCAL_ACP_INTEGRATION_ID,
            protocolVersion: 1,
            transport: 'stdio',
            modelConfigId: 'foundry-local.model',
        });
        expect(connectionInfo.negotiation).to.deep.equal({
            defaultVersion: 1,
            supportedVersions: [1],
        });
        expect(connectionInfo.models.map((model) => model.id)).to.include(SMOKE_MODEL_ID);
        expect(connectionInfo.acpV2Draft).to.equal(undefined);

        await createAcpClient({ name: 'manager-smoke-client' })
            .connectWith(agent.app, async (ctx) => {
                const init = await ctx.request(methods.agent.initialize, {
                    protocolVersion: PROTOCOL_VERSION,
                    clientCapabilities: {},
                });

                expect(init.protocolVersion).to.equal(PROTOCOL_VERSION);

                const metadata = init.agentCapabilities?._meta?.[
                    FOUNDRY_LOCAL_ACP_INTEGRATION_ID
                ] as {
                    negotiation?: { defaultVersion?: number; supportedVersions?: number[] };
                    acpV2Draft?: unknown;
                };

                expect(metadata.negotiation).to.deep.equal({
                    defaultVersion: 1,
                    supportedVersions: [1],
                });
                expect(metadata.acpV2Draft).to.equal(undefined);

                const created = await ctx.request(methods.agent.session.new, {
                    cwd: process.cwd(),
                    mcpServers: [],
                });

                expect(created.sessionId).to.be.a('string').and.not.empty;
                expect(created.configOptions?.[0]).to.deep.include({
                    id: 'foundry-local.model',
                    category: 'model',
                    currentValue: SMOKE_MODEL_ID,
                });

                await ctx.request(methods.agent.session.close, {
                    sessionId: created.sessionId,
                });
            });
    });
});
