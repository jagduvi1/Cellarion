// A grape's colour is stored in English ('Red' or 'White', the Grape model's
// enum). This turns it into the reader's language. Any other value is a label
// the caller already wrote (GrapePicker also lists classification tiers, whose
// "colour" is the translated tier kind), so it passes through unchanged.
const KEYS = { Red: 'red', White: 'white' };

export function grapeColorLabel(t, color) {
  const key = KEYS[color];
  return key ? t(`grapeColor.${key}`) : color;
}
