/**
 * User control API.
 *
 * Params
 * 	op: adduser, deleteuser, getusers, getpermissions, setusers, setpermissions, addpermissionstocurrentuser
 *
 * Returns or expects users array {users: [{userid, name}]}
 * or permissions array {permissions: [{userid, permissions:[]}]}
 * 
 * apppath is needed for deleteuser, setusers, setpermissions, addpermissionstocurrentuser
 *
 * Each permission must be of the form asset_path: site/<theme>/<post_type>|[read|write|delete]
 *
 * addpermissionstocurrentuser: {permissions: ["site/theme/post_type|read", ...]}. Adds permissions to the
 * logged in user, e.g. after a non-admin creates a theme or post type. Only allowed on assets strictly
 * below an asset the user already holds write on: site|write allows site/<theme>|..., and
 * site/<theme>|write allows site/<theme>/<post_type>|...
 *
 * (C) 2025 TekMonks. All rights reserved.
 */

const db = require(`${WEBSCROLLS_CONSTANTS.LIB_DIR}/db.js`);
const app = require(`${WEBSCROLLS_CONSTANTS.LIB_DIR}/app.js`);
const login = require(`${WEBSCROLLS_CONSTANTS.API_DIR}/login.js`);
const cms = require(`${WEBSCROLLS_CONSTANTS.COMPONENTS_DIR}/xbin/lib/cms.js`);
const xbinsecuritychecker = require(`${WEBSCROLLS_CONSTANTS.COMPONENTS_DIR}/xbin/lib/xbinsecuritychecker.js`);

exports.doService = async (jsonReq, _servObject, headers) => {
    if (!validateRequest(jsonReq)) {LOG.error("Validation failure for usercontrol."); return CONSTANTS.FALSE_RESULT;}

	if (jsonReq.op == "adduser") return {result: await db.addUser(jsonReq.userid, jsonReq.name)};
    else if (jsonReq.op == "deleteuser") {
        const userid = jsonReq.userid;
        if (!await xbinsecuritychecker.modifyUserPermissions(userid, {})) {
            LOG.error(`deleteuser: XBin revoke failed for ${userid}, user not deleted.`);
            return CONSTANTS.FALSE_RESULT;
        }
        const result = await db.deleteUser(userid);
        if (!result) {
            LOG.error(`deleteuser: DB delete failed for ${userid}, restoring XBin permissions.`);
            try {
                const failed = await _syncXBin(await db.getPermissions(userid), [], headers, jsonReq.apppath);
                if (failed.length) LOG.error(`deleteuser: XBin restore failed for ${userid}, DB and XBin out of sync.`);
            } catch (err) { LOG.error(`deleteuser: XBin restore failed for ${userid}: ${err}, databases out of sync as Xbin doesn't have these permissions anymore`); }
        }
        return {result};
    }
    else if (jsonReq.op == "getusers") {
        const users = await db.getUserOrAllUsers(jsonReq.userid);
        return {users, result: users?.length?true:false};
    }
    else if (jsonReq.op == "getpermissions") {
        const permissions = await db.getPermissions(jsonReq.userid);
        return {permissions, result: permissions?.length?true:false};
    }
    else if (jsonReq.op == "setusers") {
        const oldUsers = await db.getUserOrAllUsers();
        if (!Array.isArray(oldUsers)) {LOG.error("setusers: could not read current users, aborting."); return CONSTANTS.FALSE_RESULT;}
        const newIDs = new Set(jsonReq.users.map(u => u.userid));
        const removedIDs = oldUsers.map(u => u.userid).filter(id => !newIDs.has(id));
        const revoked = []; for (const userid of removedIDs) {
            if (!await xbinsecuritychecker.modifyUserPermissions(userid, {})) {
                LOG.error(`setusers: XBin revoke failed for ${userid}, aborting.`);
                await _restoreXBin(revoked, headers, jsonReq.apppath);
                return CONSTANTS.FALSE_RESULT;
            }
            revoked.push(userid);
        }
        const result = await db.setUsers(jsonReq.users);
        if (!result) {LOG.error("setusers: DB update failed, restoring XBin permissions."); 
            await _restoreXBin(revoked, headers, jsonReq.apppath);}
        return {result};
    }
    else if (jsonReq.op == "setpermissions") {
        const oldpermissions = await db.getPermissions();
        if (!Array.isArray(oldpermissions)) {LOG.error("setpermissions: could not read current permissions, aborting."); return CONSTANTS.FALSE_RESULT;}
        if (!await db.setPermissions(jsonReq.permissions)) return CONSTANTS.FALSE_RESULT;
        try {
            const failed = await _syncXBin(jsonReq.permissions, oldpermissions, headers, jsonReq.apppath);
            if (failed.length) throw new Error(`XBin update failed for ${failed.join(", ")}`);
            return CONSTANTS.TRUE_RESULT;
        } catch (err) {
            LOG.error(`setpermissions failed, rolling back: ${err}`);
            try {
                await db.setPermissions(oldpermissions);
                const failed = await _syncXBin(oldpermissions, jsonReq.permissions, headers, jsonReq.apppath);
                if (failed.length) LOG.error(`Rollback: XBin restore failed for ${failed.join(", ")}`);
            } catch (rollbackErr) { LOG.error(`Rollback failed, DB and XBin may be out of sync: ${rollbackErr}`); }
            return CONSTANTS.FALSE_RESULT;
        }
    }
    else if (jsonReq.op == "addpermissionstocurrentuser") 
        return await _addPermissionsToLoggedInUser(jsonReq.permissions, headers, jsonReq.apppath);
    else return CONSTANTS.FALSE_RESULT;
}

// "site/theme/post|write" => "site/theme/post" and "write"
const _pathOf = permission => permission.split("|")[0];
const _permissionOf = permission => permission.split("|")[1];
// True if permission's asset sits strictly below one of the writeable assets
function _isThisPermissibleBasedOnCurrentlyWritableAssets(permission, currentlyWritableAssets) {
    const path = _pathOf(permission);
    for (const currentlyWriteableAsset of currentlyWritableAssets) 
        if (path.startsWith(`${currentlyWriteableAsset}/`)) return true;
    return false;
}
// Adds permissionsToAdd to the logged in user, e.g. after a non-admin creates a theme or post type. Each
// permission must be on an asset strictly below an asset the user already holds write on.
async function _addPermissionsToLoggedInUser(permissionsToAdd, headers, apppath) {
    const userid = login.getID(headers);
    if (!userid) {LOG.error("_addPermissionsToLoggedInUser: could not identify user, rejecting."); return CONSTANTS.FALSE_RESULT;}
    const userPermissionsObject = await db.getPermissions(userid);
    if (!Array.isArray(userPermissionsObject)) {LOG.error(`_addPermissionsToLoggedInUser: could not read permissions for ${userid}, aborting.`); return CONSTANTS.FALSE_RESULT;}
    const oldUserPermissions = userPermissionsObject[0]?.permissions || [];   // no row means no permissions yet

    const currentlyWritableAssets = []; for (const permission of oldUserPermissions)
        if (_permissionOf(permission) == "write") currentlyWritableAssets.push(_pathOf(permission));
    for (const permission of permissionsToAdd) if (!_isThisPermissibleBasedOnCurrentlyWritableAssets(permission, currentlyWritableAssets)) {
        LOG.error(`_addPermissionsToLoggedInUser: ${userid} has no write permission above ${permission}, rejecting.`);
        return CONSTANTS.FALSE_RESULT;
    }

    const newUserPermissions = [...oldUserPermissions];
    for (const permission of permissionsToAdd) if (!newUserPermissions.includes(permission)) newUserPermissions.push(permission);
    if (newUserPermissions.length == oldUserPermissions.length) return CONSTANTS.TRUE_RESULT;   // already has them all

    LOG.info(`_addPermissionsToLoggedInUser: adding ${permissionsToAdd.join(", ")} to ${userid}.`);
    if (!await db.setPermissions([{userid, permissions: newUserPermissions}], true)) return CONSTANTS.FALSE_RESULT;
    try { if (await _setUserXBinPermissions(userid, newUserPermissions, headers, apppath)) return CONSTANTS.TRUE_RESULT; }
    catch (err) { LOG.error(`_addPermissionsToLoggedInUser: XBin error for ${userid}: ${err}`); }
    LOG.error(`_addPermissionsToLoggedInUser: XBin update failed for ${userid}, rolling back.`);
    try {
        await db.setPermissions([{userid, permissions: oldUserPermissions}], true);
        if (!await _setUserXBinPermissions(userid, oldUserPermissions, headers, apppath))
            LOG.error(`Rollback: XBin restore failed for ${userid}, DB and XBin out of sync.`);
    } catch (err) { LOG.error(`Rollback failed for ${userid}, DB and XBin may be out of sync: ${err}`); }
    return CONSTANTS.FALSE_RESULT;
}

// Sets one user's XBin permissions to exactly the given permission strings (an empty list clears them).
async function _setUserXBinPermissions(userid, userPermissions, headers, apppath) {
    const [xbinPermissions] = await _createXBinPermissions([{userid, permissions: userPermissions}], headers, apppath);
    return await xbinsecuritychecker.modifyUserPermissions(userid, xbinPermissions.pathsAndPermissions);
}

// Re-applies the DB's current permissions to XBin for the given users (used to undo a revoke).
async function _restoreXBin(userids, headers, apppath) {
    if (!userids.length) return;
    try {
        const ids = new Set(userids);
        const failed = await _syncXBin((await db.getPermissions()).filter(p => ids.has(p.userid)), [], headers, apppath);
        if (failed.length) LOG.error(`XBin restore failed for ${failed.join(", ")}, DB and XBin out of sync.`);
    } catch (err) { LOG.error(`XBin restore failed for ${userids.join(", ")}: ${err}`); }
}

// Makes XBin match targetPermissions exactly: applies every target user's paths,
// and clears users present in previousPermissions but absent from the target.
// Returns the userids whose XBin update failed.
async function _syncXBin(targetPermissions, previousPermissions, headers, apppath) {
    const target = await _createXBinPermissions(targetPermissions, headers, apppath);
    const targetUsers = new Set(target.map(p => p.userid));
    const toClear = [...new Set(previousPermissions.map(p => p.userid))].filter(u => !targetUsers.has(u));
    const failed = [];
    for (const p of target)
        if (!await xbinsecuritychecker.modifyUserPermissions(p.userid, p.pathsAndPermissions)) failed.push(p.userid);
    for (const userid of toClear)
        if (!await xbinsecuritychecker.modifyUserPermissions(userid, {})) failed.push(userid);
    return failed;
}

// input: [{user1, permissions:["site/theme|read"...]}, {user2: permissions:["site/theme/post|read"...]}]
// reformattedPermissions => {user1: {pathsAndPermissions: {path1: [], path2: [], ...}, user2: {pathsAndPermissions: {path1: [], path2: [], ...}}
// return: [{user1, pathsAndPermissions: {path1: ["read", "write"], path2: ["read", "write", "delete"], ...}}]
async function _createXBinPermissions(userids_and_permissions, headers, apppath) {
    const reformattedPermissions = {};
    for (const userid_and_permissions of userids_and_permissions) {
        if (!reformattedPermissions[userid_and_permissions.userid])
            reformattedPermissions[userid_and_permissions.userid] = {pathsAndPermissions: {}};
        const thisUserIDObject = reformattedPermissions[userid_and_permissions.userid];
        for (const permission of userid_and_permissions.permissions) {
            const thisPath = permission.split("|")[0].replace(/^site\/?/, "/"); // can be / or /theme or /theme/post_type
            const extraInfo = thisPath.split("/").length < 3 ? app.getExtraInfo(app.cmstypes.themes, apppath) : app.getExtraInfo(app.cmstypes.cms, apppath);
            const thisFullPath = await cms.getFullPath(headers, thisPath, extraInfo);
            const permissionThis = permission.split("|")[1];
            const pathPermissionsArray = thisUserIDObject.pathsAndPermissions[thisFullPath]||[];
            if (!pathPermissionsArray.includes(permissionThis)) pathPermissionsArray.push(permissionThis);
            thisUserIDObject.pathsAndPermissions[thisFullPath] = pathPermissionsArray;
        }
    }

    const retPermissions = []; for (const userid of Object.keys(reformattedPermissions))
        retPermissions.push({userid, pathsAndPermissions: reformattedPermissions[userid].pathsAndPermissions});
    return retPermissions;
}

const PERM_RE = /^site(\/(?!\.{1,2}(\/|\|))[^\/|\\]+){0,2}\|(read|write|delete)$/;
const _validPermissionStrings = list => Array.isArray(list) && list.every(s => typeof s == "string" && PERM_RE.test(s));
const validateRequest = jsonReq => {
    if (!jsonReq?.op) return false;
    if (["adduser", "deleteuser"].includes(jsonReq.op) && !jsonReq.userid) return false;
    if (jsonReq.op == "setusers" && !(Array.isArray(jsonReq.users) && jsonReq.users.every(u => u?.userid) &&
        new Set(jsonReq.users.map(u => u.userid)).size == jsonReq.users.length)) return false;
    if (jsonReq.op == "setpermissions") return Array.isArray(jsonReq.permissions) &&
        jsonReq.permissions.every(p => p?.userid && _validPermissionStrings(p.permissions)) &&
        new Set(jsonReq.permissions.map(p => p.userid)).size == jsonReq.permissions.length;
    if (jsonReq.op == "addpermissionstocurrentuser") return _validPermissionStrings(jsonReq.permissions);
    return true;
}