[foundry-local-sdk](../README.md) / LiveAudioTranscriptionOptions

# Class: LiveAudioTranscriptionOptions

Audio format settings for a streaming session.
Must be configured before calling start().
Settings are frozen once the session starts.

## Constructors

### Constructor

```ts
new LiveAudioTranscriptionOptions(): LiveAudioTranscriptionOptions;
```

#### Returns

`LiveAudioTranscriptionOptions`

## Properties

### bitsPerSample

```ts
bitsPerSample: number = 16;
```

Bits per sample. Default: 16.

***

### channels

```ts
channels: number = 1;
```

Number of audio channels. Default: 1 (mono).

***

### language?

```ts
optional language?: string;
```

Optional BCP-47 language hint (e.g., "en", "zh").

***

### pushQueueCapacity

```ts
pushQueueCapacity: number = 100;
```

Maximum number of audio chunks buffered in the internal push queue. Default: 100.

***

### sampleRate

```ts
sampleRate: number = 16000;
```

PCM sample rate in Hz. Default: 16000.
