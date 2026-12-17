import type { CatalogEntry } from './catalog';

const HTTP_LUA_URL = 'https://github.com/openresty/lua-nginx-module#';
const STREAM_LUA_URL = 'https://github.com/openresty/stream-lua-nginx-module#';

function httpLuaBlock(name: string, contexts: string[], description: string, syntax = `${name} { ... }`): CatalogEntry {
  return {
    name,
    module: 'ngx_http_lua_module',
    family: 'http',
    syntax: [syntax],
    default: [],
    contexts,
    url: `${HTTP_LUA_URL}${name}`,
    description,
    thirdParty: true,
  };
}

function streamLuaBlock(name: string, contexts: string[], description: string): CatalogEntry {
  return {
    name,
    module: 'ngx_stream_lua_module',
    family: 'stream',
    syntax: [`${name} { ... }`],
    default: [],
    contexts,
    url: `${STREAM_LUA_URL}${name}`,
    description,
    thirdParty: true,
  };
}

/**
 * Official OpenResty `*_by_lua_block` directives across `ngx_http_lua_module`
 * and `ngx_stream_lua_module`, matching the module command tables so valid
 * contexts validate cleanly, misplaced blocks are caught, and hover/completion
 * document them.
 */
export const OPENRESTY_LUA_BLOCK_DIRECTIVES: readonly CatalogEntry[] = [
  // ngx_http_lua_module
  httpLuaBlock(
    'init_by_lua_block',
    ['http'],
    'Runs inline Lua code on the global Lua VM level when the nginx master process loads the configuration.'
  ),
  httpLuaBlock(
    'init_worker_by_lua_block',
    ['http'],
    'Runs inline Lua code upon every nginx worker process startup (for timers, health checks, and per-worker state).'
  ),
  httpLuaBlock(
    'exit_worker_by_lua_block',
    ['http'],
    'Runs inline Lua code when an nginx worker process is exiting.'
  ),
  httpLuaBlock(
    'set_by_lua_block',
    ['server', 'if in server', 'location', 'if in location'],
    'Executes inline Lua code and assigns its return value to the nginx variable `$res`.',
    'set_by_lua_block $res { ... }'
  ),
  httpLuaBlock(
    'server_rewrite_by_lua_block',
    ['http', 'server'],
    'Acts as a server-level rewrite phase handler executing inline Lua code before location matching.'
  ),
  httpLuaBlock(
    'rewrite_by_lua_block',
    ['http', 'server', 'location', 'if in location'],
    'Acts as a rewrite phase handler executing inline Lua code for every request.'
  ),
  httpLuaBlock(
    'access_by_lua_block',
    ['http', 'server', 'location', 'if in location'],
    'Acts as an access phase handler executing inline Lua code for authentication, authorization, and access control.'
  ),
  httpLuaBlock(
    'precontent_by_lua_block',
    ['http', 'server', 'location', 'if in location'],
    'Acts as a precontent phase handler executing inline Lua code before the content phase.'
  ),
  httpLuaBlock(
    'content_by_lua_block',
    ['location', 'if in location'],
    'Acts as a content handler executing inline Lua code to generate the response for a location.'
  ),
  httpLuaBlock(
    'balancer_by_lua_block',
    ['upstream'],
    'Runs inline Lua code in an upstream block to select backend peers dynamically via `ngx.balancer`.'
  ),
  httpLuaBlock(
    'header_filter_by_lua_block',
    ['http', 'server', 'location', 'if in location'],
    'Runs inline Lua code as an output header filter to inspect or modify response headers.'
  ),
  httpLuaBlock(
    'body_filter_by_lua_block',
    ['http', 'server', 'location', 'if in location'],
    'Runs inline Lua code as an output body filter to inspect or transform response body chunks.'
  ),
  httpLuaBlock(
    'log_by_lua_block',
    ['http', 'server', 'location', 'if in location'],
    'Runs inline Lua code during the log request processing phase.'
  ),
  httpLuaBlock(
    'ssl_client_hello_by_lua_block',
    ['http', 'server'],
    'Runs inline Lua code when a TLS ClientHello message is received from a downstream client.'
  ),
  httpLuaBlock(
    'ssl_certificate_by_lua_block',
    ['http', 'server'],
    'Runs inline Lua code during the TLS handshake to select or set SSL certificates and keys dynamically.'
  ),
  httpLuaBlock(
    'ssl_session_fetch_by_lua_block',
    ['http'],
    'Runs inline Lua code to look up cached TLS sessions by session ID.'
  ),
  httpLuaBlock(
    'ssl_session_store_by_lua_block',
    ['http'],
    'Runs inline Lua code to persist newly negotiated TLS sessions.'
  ),
  httpLuaBlock(
    'proxy_ssl_certificate_by_lua_block',
    ['location', 'if in location'],
    'Runs inline Lua code to set client certificates dynamically when connecting to an upstream HTTPS server.'
  ),
  httpLuaBlock(
    'proxy_ssl_verify_by_lua_block',
    ['location', 'if in location'],
    'Runs inline Lua code to perform custom certificate verification when connecting to an upstream HTTPS server.'
  ),

  // ngx_stream_lua_module
  streamLuaBlock(
    'init_by_lua_block',
    ['stream'],
    'Runs inline Lua code on the global stream Lua VM level when the nginx master process loads the configuration.'
  ),
  streamLuaBlock(
    'init_worker_by_lua_block',
    ['stream'],
    'Runs inline Lua code upon every nginx worker process startup in the stream subsystem.'
  ),
  streamLuaBlock(
    'preread_by_lua_block',
    ['stream', 'server'],
    'Runs inline Lua code during the stream preread phase for each incoming TCP/UDP connection.'
  ),
  streamLuaBlock(
    'content_by_lua_block',
    ['server'],
    'Acts as a stream content handler executing inline Lua code to handle the downstream socket directly.'
  ),
  streamLuaBlock(
    'balancer_by_lua_block',
    ['upstream'],
    'Runs inline Lua code in a stream upstream block to select backend peers dynamically via `ngx.balancer`.'
  ),
  streamLuaBlock(
    'log_by_lua_block',
    ['stream', 'server'],
    'Runs inline Lua code during the stream session log phase.'
  ),
  streamLuaBlock(
    'ssl_client_hello_by_lua_block',
    ['stream', 'server'],
    'Runs inline Lua code when a TLS ClientHello message is received on a stream connection.'
  ),
  streamLuaBlock(
    'ssl_certificate_by_lua_block',
    ['stream', 'server'],
    'Runs inline Lua code during the stream TLS handshake to select SSL certificates and keys dynamically.'
  ),
  streamLuaBlock(
    'proxy_ssl_certificate_by_lua_block',
    ['server'],
    'Runs inline Lua code to set client certificates dynamically when connecting to a TLS stream upstream.'
  ),
  streamLuaBlock(
    'proxy_ssl_verify_by_lua_block',
    ['server'],
    'Runs inline Lua code to perform custom certificate verification when connecting to a TLS stream upstream.'
  ),
];
