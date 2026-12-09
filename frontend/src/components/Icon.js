import React from 'react';
import PropTypes from 'prop-types';

// Pixel sizes for the app's icons: sm in badges and small buttons, md in
// menus and links, lg in the phone's action bar.
export const ICON_SIZES = { sm: 14, md: 16, lg: 18 };

/**
 * One icon from lucide-react, drawn in the colour of the text around it
 * (currentColor), so it follows the theme and the button it sits in.
 * Decorative by default: give `label` only when the icon stands alone and
 * nothing else names it.
 *
 *   import { SquarePen } from 'lucide-react';
 *   <Icon icon={SquarePen} size="sm" />
 */
export default function Icon({ icon: Glyph, size = 'md', label, className, ...rest }) {
  const px = typeof size === 'number' ? size : ICON_SIZES[size];
  return (
    <Glyph
      size={px}
      strokeWidth={2}
      className={className ? `icon ${className}` : 'icon'}
      focusable="false"
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      {...rest}
    />
  );
}

Icon.propTypes = {
  icon: PropTypes.elementType.isRequired,
  size: PropTypes.oneOfType([PropTypes.oneOf(Object.keys(ICON_SIZES)), PropTypes.number]),
  label: PropTypes.string,
  className: PropTypes.string,
};
