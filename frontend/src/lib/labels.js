/** Plain-language names for backend enums. The raw id stays available as a tooltip. */
export const STATE_LABELS = {
  INIT: 'Initialized',
  BANK_LOCKED: 'Bank locked',
  PAPERS_SEALED: 'Papers sealed',
  MERKLE_ANCHORED: 'Root anchored',
  QUORUM_ARMED: 'Quorum armed',
  RELEASE_OPEN: 'Release open',
  EXAM_CLOSED: 'Exam closed',
  AUDIT_DONE: 'Audit done',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
  SINGLE_SOURCE: 'Single source',
  MIXED_SOURCES: 'Mixed sources',
  SETTER_SIDE_LEAK: 'Setter-side leak',
  LIKELY_FABRICATED: 'Likely fabricated',
  INCONCLUSIVE: 'Inconclusive',
  exact: 'Exact',
  altered: 'Altered',
  unmatched: 'Unmatched',
};

// Audit-log event names.
const EVENT_LABELS = {
  BEACON_FETCHED: 'Beacon fetched',
  BEACON_ACCEPTED: 'Beacon accepted',
  QUORUM_BAD_SHARE: 'Bad share rejected',
  ARCHIVE_OPEN: 'Archive opened',
  ARCHIVE_CLOSE: 'Archive closed',
  ARCHIVE_CLOSED: 'Archive closed',
  VERSION_SWITCH: 'Version switched',
  RECEIPT: 'Center receipt',
  SOFT_RESET: 'Approvals cleared',
  TAMPER_TOGGLE: 'Tamper drill changed',
};

/** Plain-language label for a backend id; unknown SCREAMING_CASE ids become sentence case. */
export function humanize(id) {
  if (id == null) return '';
  const known = STATE_LABELS[id] ?? EVENT_LABELS[id];
  if (known) return known;
  if (/^[A-Z0-9_]+$/.test(id)) {
    const words = id.toLowerCase().replace(/_/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  return id;
}
