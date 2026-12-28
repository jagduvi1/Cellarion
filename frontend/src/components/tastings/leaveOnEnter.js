/**
 * onKeyDown of a field with one line in it that is saved when it is left: Enter
 * leaves it. Not the Enter that takes the word an input method offers.
 */
export const leaveOnEnter = (e) => {
  if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
};
