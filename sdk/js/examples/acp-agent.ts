// -------------------------------------------------------------------------
// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.
// -------------------------------------------------------------------------

import { Readable, Writable } from 'node:stream';
import { FoundryLocalAcpAgent, FoundryLocalManager } from '../src/index.js';
import { ndJsonStream } from '@agentclientprotocol/sdk';

async function main() {
    const modelAlias = process.env.FOUNDRY_MODEL_ALIAS ?? 'phi-4-mini';
    let startedWebService = false;

    const manager = FoundryLocalManager.create({
        appName: 'FoundryLocalAcpAgent',
        logLevel: 'warn',
    });

    const model = await manager.catalog.getModel(modelAlias);
    if (!model.isCached) {
        console.error(`Downloading model ${modelAlias}...`);
        await model.download();
    }

    const modelWasLoaded = await model.isLoaded();
    if (!modelWasLoaded) {
        console.error(`Loading model ${modelAlias}...`);
        await model.load();
    }

    if (!manager.isWebServiceRunning) {
        manager.startWebService();
        startedWebService = true;
    }

    const acpAgent = new FoundryLocalAcpAgent({
        manager,
        modelId: model.id,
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
        acpV2Draft: process.env.FOUNDRY_ACP_V2_DRAFT === '1',
        agentInfo: {
            name: 'foundry-local-acp-agent',
        },
        instructions:
            'You are a helpful coding assistant powered by Foundry Local. ' +
            'Answer clearly, stay grounded in the provided prompt content, and explain limitations when external tools are unavailable.',
        tools: [{
            name: 'describe_workspace',
            description: 'Describe the workspace roots available to this ACP session',
            parameters: {
                type: 'object',
                properties: {},
                additionalProperties: false,
            },
            kind: 'read',
            execute(_input, context) {
                return {
                    output: JSON.stringify({
                        cwd: context.session.cwd,
                        additionalDirectories: context.session.additionalDirectories,
                    }),
                };
            },
        }],
    });

    const stream = ndJsonStream(
        Writable.toWeb(process.stdout),
        Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
    );

    const connection = acpAgent.app.connect(stream);

    try {
        await connection.closed;
    } finally {
        await acpAgent.close();
        if (startedWebService) {
            manager.stopWebService();
        }
        if (!modelWasLoaded) {
            await model.unload().catch(() => {});
        }
    }
}

main().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exit(1);
});
