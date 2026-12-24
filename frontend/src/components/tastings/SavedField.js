import PropTypes from 'prop-types';
import SaveState from './SaveState';
import { leaveOnEnter } from './leaveOnEnter';
import useSavedField from '../../hooks/useSavedField';
import useWhenGone from '../../hooks/useWhenGone';

/**
 * A text field that is saved when the one filling it in leaves it
 * (hooks/useSavedField), by Enter too where it has one line, and when it goes off
 * the screen: in a tasting's setup, and the name of a group. One that is
 * `required` is never saved empty.
 */
export default function SavedField({ name, label, stored, maxLength, onSave, multiline = false, required = false, placeholder }) {
  const field = useSavedField({ name, stored: stored || '', save: onSave });
  const leave = () => {
    const text = field.text.trim();
    field.leave(required && !text ? undefined : text);
  };
  useWhenGone(leave);
  const props = {
    className: 'input', value: field.text, maxLength, placeholder,
    onFocus: () => field.type(field.text), onChange: (e) => field.type(e.target.value), onBlur: leave,
  };
  return (
    <>
      <label className="tasting-field">
        <span>{label}</span>
        {multiline ? <textarea rows={2} {...props} /> : <input type="text" onKeyDown={leaveOnEnter} {...props} />}
      </label>
      {field.waiting && <SaveState state="waiting" />}
    </>
  );
}
SavedField.propTypes = {
  name: PropTypes.string.isRequired, label: PropTypes.string.isRequired, stored: PropTypes.string,
  maxLength: PropTypes.number, onSave: PropTypes.func.isRequired, multiline: PropTypes.bool, required: PropTypes.bool, placeholder: PropTypes.string,
};
