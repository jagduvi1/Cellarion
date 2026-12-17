// Translation keys for status codes the API sends, so a badge shows the
// status by name in the reader's language instead of the raw code.
export const REQUEST_STATUS_KEYS = {
  pending: 'wineRequests.statusPending',
  resolved: 'wineRequests.statusResolved',
  rejected: 'wineRequests.statusRejected',
  withdrawn: 'wineRequests.statusWithdrawn',
};

export const IMAGE_STATUS_KEYS = {
  uploaded: 'admin.images.statusUploaded',
  processing: 'admin.images.statusProcessing',
  processed: 'admin.images.statusProcessed',
  approved: 'admin.images.statusApproved',
  rejected: 'admin.images.statusRejected',
};

// The name of a status, or the code itself when it has no name yet.
export const statusLabel = (keys, status, t) => (keys[status] ? t(keys[status]) : status);
