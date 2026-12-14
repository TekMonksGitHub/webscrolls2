/**
 * Sets permissions for the currently logged in user, called by themselves.
 *
 * Params - permissions
 *
 * Expects permissions array {permissions: ["site/theme/post_type|read", ...]}.
 * 
 * Only allowed on assets strictly below an asset the user already holds write on: 
 * site|write allows site/<theme>|..., and
 * site/<theme>|write allows site/<theme>/<post_type>|...
 *
 * (C) 2026 TekMonks. All rights reserved.
 */

const usercontrol = require(`${WEBSCROLLS_CONSTANTS.API_DIR}/usercontrol.js`);

exports.doService = async (jsonReq, servObject, headers) => {
    if (!validateRequest(jsonReq)) {LOG.error("Validation failure for setpermissionsforcurrentuser."); return CONSTANTS.FALSE_RESULT;}
	return usercontrol.doService({op: "addpermissionstocurrentuser", permissions: jsonReq.permissions, 
        apppath: jsonReq.apppath}, servObject, headers);
}

const PERM_RE = /^site(\/(?!\.{1,2}(\/|\|))[^\/|\\]+){0,2}\|(read|write|delete)$/;
const _validPermissionStrings = permissions => Array.isArray(permissions) && permissions.every(s => typeof s == "string" && PERM_RE.test(s));
const validateRequest = jsonReq => _validPermissionStrings(jsonReq.permissions);