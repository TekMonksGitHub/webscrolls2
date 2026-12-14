/* 
 * (C) 2015 TekMonks. All rights reserved.
 * License: See enclosed LICENSE file.
 */

const path = require("path");

exports.APP_ROOT = `${path.resolve(`${__dirname}/../`)}`;

exports.DB_DIR = `${exports.APP_ROOT}/db`;
exports.LIB_DIR = `${exports.APP_ROOT}/lib`;
exports.API_DIR = `${exports.APP_ROOT}/apis`;
exports.CONF_DIR = `${exports.APP_ROOT}/conf`;
exports.COMPONENTS_DIR = `${exports.APP_ROOT}/components`;
exports.FRONTEND_ROOT = `${path.resolve(`${exports.APP_ROOT}/../../../frontend/`)}`;

exports.ROLES = Object.freeze({ADMIN: "admin"});

exports.MEM_KEY = "_org_webscrolls_memory_key_";
