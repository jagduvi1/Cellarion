/** A photo everyone sees: approved and public. Its label close-up is anyone's to correct. */
export const isPublishedPhoto = (image) => !!image && image.status === 'approved' && image.visibility === 'public';
