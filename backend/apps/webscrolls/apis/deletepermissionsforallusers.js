/**
 * Deletes the given permissions for all users. The caller must own the parent
 * asset for permissions being sought to be deleted or admin.
 *
 * Params - permissionsToDelete
 *
 * Expects permissions array {permissionsToDelete: ["site/theme/post_type|read", ...]}.
 * 
 * Only allowed on assets strictly below an asset the user already holds write on: 
 * site|write allows site/<theme>|..., and
 * site/<theme>|write allows site/<theme>/<post_type>|...
 *
 * (C) 2026 TekMonks. All rights reserved.
 */

const usercontrol = require(`${WEBSCROLLS_CONSTANTS.API_DIR}/usercontrol.js`);

exports.doService = async (jsonReq, servObject, headers) => {
    if (!validateRequest(jsonReq)) {LOG.error("Validation failure for deletepermissionsforallusers."); return CONSTANTS.FALSE_RESULT;}
    return usercontrol.doService({op: "deletepermissionsforallusers", permissions: jsonReq.permissionsToDelete, 
        apppath: jsonReq.apppath}, servObject, headers);
}

const PERM_RE = /^site(\/(?!\.{1,2}(\/|\|))[^\/|\\]+){0,2}\|(read|write|delete)$/;
const _validPermissionStrings = permissions => Array.isArray(permissions) && permissions.length > 0 && 
    permissions.every(s => typeof s == "string" && PERM_RE.test(s));
const validateRequest = jsonReq => _validPermissionStrings(jsonReq.permissionsToDelete) && jsonReq.apppath;