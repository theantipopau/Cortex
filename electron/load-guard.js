'use strict';

const ASSET_PATH = /(?:^|[\\/])assets[\\/]/i;
const LOAD_ERROR = /failed to load resource|err_file_not_found|net::err|could not load|not found/i;

/** A renderer console error that names a relative /assets/ URL. */
function isAssetLoadFailure(message, sourceId = '') {
  const text = `${sourceId || ''} ${message || ''}`;
  return ASSET_PATH.test(text) && LOAD_ERROR.test(String(message || ''));
}

module.exports = { ASSET_PATH, LOAD_ERROR, isAssetLoadFailure };
