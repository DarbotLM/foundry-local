[foundry-local-sdk](../README.md) / EmbeddingClient

# Class: EmbeddingClient

Client for generating text embeddings with a loaded model.
Follows the OpenAI Embeddings API structure.

## Methods

### generateEmbedding()

```ts
generateEmbedding(input): Promise<any>;
```

Generates embeddings for the given input text.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `input` | `string` | The text to generate embeddings for. |

#### Returns

`Promise`\<`any`\>

The embedding response containing the embedding vector.

***

### generateEmbeddings()

```ts
generateEmbeddings(inputs): Promise<any>;
```

Generates embeddings for multiple input texts in a single request.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `inputs` | `string`[] | The texts to generate embeddings for. |

#### Returns

`Promise`\<`any`\>

The embedding response containing one embedding vector per input.
