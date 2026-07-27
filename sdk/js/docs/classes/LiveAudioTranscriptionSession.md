[foundry-local-sdk](../README.md) / LiveAudioTranscriptionSession

# Class: LiveAudioTranscriptionSession

Client for real-time audio streaming ASR (Automatic Speech Recognition).
Audio data from a microphone (or other source) is pushed in as PCM chunks,
and transcription results are returned as an async iterable.

Mirrors the C# LiveAudioTranscriptionSession.

## Properties

### settings

```ts
settings: LiveAudioTranscriptionOptions;
```

Configuration settings for the streaming session.
Must be configured before calling start(). Settings are snapshotted at start();
changes made after start() are ignored for the current session.

## Methods

### append()

```ts
append(pcmData): Promise<void>;
```

Push a chunk of raw PCM audio data to the streaming session.
Can be called from any context. Chunks are internally queued
and serialized to native core one at a time.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `pcmData` | `Uint8Array` | Raw PCM audio bytes matching the configured format. |

#### Returns

`Promise`\<`void`\>

***

### dispose()

```ts
dispose(): Promise<void>;
```

Dispose the client and stop any active session.
Safe to call multiple times.

#### Returns

`Promise`\<`void`\>

***

### getStream()

```ts
getStream(): AsyncGenerator<LiveAudioTranscriptionResponse>;
```

Get the async iterable of transcription results.
Results arrive as the native ASR engine processes audio data.

Usage:
```ts
for await (const result of session.getStream()) {
    console.log(result.content[0].text);
}
```

#### Returns

`AsyncGenerator`\<[`LiveAudioTranscriptionResponse`](../README.md#liveaudiotranscriptionresponse)\>

***

### start()

```ts
start(): Promise<void>;
```

Start a real-time audio streaming session.
Must be called before append() or getStream().
Settings are frozen after this call.

#### Returns

`Promise`\<`void`\>

***

### stop()

```ts
stop(): Promise<void>;
```

Signal end-of-audio and stop the streaming session.
Any remaining buffered audio in the push queue will be drained to native core first.
Final results are delivered through getStream() before it completes.

#### Returns

`Promise`\<`void`\>
