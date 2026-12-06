// macOS includes effect voices alongside ordinary English narration voices.
const EFFECT_VOICE = /\b(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Fred|Good News|Grandma|Grandpa|Jester|Junior|Kathy|Organ|Ralph|Superstar|Trinoids|Whisper|Wobble|Zarvox)\b/i;

export function chooseEnglishVoice(voices: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  const english = voices.filter(voice => voice.localService
    && /^en[-_]/i.test(voice.lang) && !EFFECT_VOICE.test(voice.name));
  return english.find(voice => /^Samantha\b/i.test(voice.name) && /^en[-_]US$/i.test(voice.lang))
    ?? english.find(voice => voice.default && /^en[-_]US$/i.test(voice.lang))
    ?? english.find(voice => voice.default)
    ?? english.find(voice => /^Alex\b/i.test(voice.name))
    ?? english.find(voice => /^en[-_]US$/i.test(voice.lang))
    ?? english[0];
}

let lastQuestionKey: string | undefined;
let pendingQuestion: { key: string; word: string; canSpeak: () => boolean } | undefined;

export function cancelWordSpeech(): void {
  pendingQuestion = undefined;
  window.speechSynthesis?.cancel();
}

export function speakEnglishWord(word: string): SpeechSynthesisVoice | undefined {
  const synthesis = window.speechSynthesis;
  const voice = chooseEnglishVoice(synthesis?.getVoices() ?? []);
  if (!synthesis || !voice) return undefined;
  cancelWordSpeech();
  const utterance = new SpeechSynthesisUtterance(word);
  utterance.voice = voice; utterance.lang = voice.lang;
  utterance.rate = .9; utterance.pitch = 1;
  synthesis.speak(utterance);
  return voice;
}

function flushQuestionSpeech(): void {
  const pending = pendingQuestion;
  if (!pending) return;
  if (!pending.canSpeak()) { pendingQuestion = undefined; return; }
  if (speakEnglishWord(pending.word)) lastQuestionKey = pending.key;
}

export function announceQuestion(key: string, word: string, canSpeak: () => boolean): void {
  if (key === lastQuestionKey || !canSpeak()) return;
  pendingQuestion = { key, word, canSpeak };
  flushQuestionSpeech();
}

// Some browsers populate their local voice list after the first render.
if (typeof window !== 'undefined') window.speechSynthesis?.addEventListener('voiceschanged', flushQuestionSpeech);
