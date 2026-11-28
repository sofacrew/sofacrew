// Text of the room log. The server sends validated fields ({kind, name,
// positionSeconds...}), never a sentence: the sentence is built here, so no viewer can
// make another one display a text of their choosing other than their own name
// (displayed as plain text). Pure logic.
import { formatTime } from './format.js';
import { t } from './i18n.js';

// Stands for the viewer's name inside a translated sentence, so the sentence can be cut
// around it (the name is then shown as plain text, in the viewer's colour).
const NAME_MARK = '\u0001';

// The sentence split into pieces: { text } for ordinary text, { text, who: true } for
// a viewer's name (which the page colours with their profile colour). Returns null if
// the event is unknown (a server newer than a player left open must not break
// anything).
export function describeEventParts(event) {
  if (!event || typeof event !== 'object') return null;
  const name = String(event.name ?? '');
  const at = Number.isFinite(event.positionSeconds) ? formatTime(event.positionSeconds) : null;

  const sentence = (key, params = {}) => t(key, { ...params, name: NAME_MARK })
    .split(NAME_MARK)
    .flatMap((piece, index) => [
      ...(index > 0 ? [{ text: name, who: true }] : []),
      ...(piece ? [{ text: piece }] : []),
    ]);

  switch (event.kind) {
    case 'join': return sentence('log.join');
    case 'leave': return sentence('log.leave');
    case 'rename': return sentence('log.rename', { previous: String(event.previousName ?? '') });
    case 'episode': {
      const which = String(event.label || event.title || t('log.episodeN', { n: Number(event.index) + 1 }));
      return event.auto ? sentence('log.episodeAuto', { which }) : sentence('log.episodeStart', { which });
    }
    case 'next-cancel': return sentence('log.nextCancel');
    case 'add': {
      const count = Number(event.count);
      return sentence('log.add', { count: Number.isInteger(count) && count > 1 ? count : 1 });
    }
    case 'lock': return sentence('log.lock');
    case 'unlock': return sentence('log.unlock');
    case 'kick': return sentence('log.kick');
    case 'pause': return sentence(at ? 'log.pause' : 'log.pauseNoTime', { time: at });
    case 'play': return sentence(at ? 'log.play' : 'log.playNoTime', { time: at });
    case 'seek': {
      if (event.via === 'skip-intro') return sentence('log.skipIntro');
      if (!at) return sentence('log.seekNoTime');
      if (Number.isFinite(event.fromSeconds) && event.positionSeconds > event.fromSeconds) return sentence('log.forward', { time: at });
      if (Number.isFinite(event.fromSeconds) && event.positionSeconds < event.fromSeconds) return sentence('log.back', { time: at });
      return sentence('log.jump', { time: at });
    }
    default: return null;
  }
}

// Returns the log sentence for an event, or null if it is unknown.
export function describeEvent(event) {
  const parts = describeEventParts(event);
  return parts ? parts.map((p) => p.text).join('') : null;
}
