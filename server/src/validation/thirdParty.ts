/**
 * Directives of widely used third-party modules. They are not in the nginx.org
 * docs, so they are never reported as unknown and their blocks are not checked.
 */
const THIRD_PARTY_PATTERNS: readonly RegExp[] = [
  /^lua_/, // lua-nginx-module / OpenResty
  /_by_lua(?:_block|_file)?$/,
  /^(?:access|content|precontent|preread|rewrite|header_filter|body_filter|log|balancer|ssl_certificate|proxy_ssl_certificate|proxy_ssl_verify|init|init_worker|set|exit_worker|ssl_session_fetch|ssl_session_store|ssl_client_hello|server_rewrite)_by_lua/,
  /^more_(?:set|clear)_(?:input_)?headers$/, // headers-more
  /^brotli/, // ngx_brotli
  /^passenger_/, // Phusion Passenger
  /^vhost_traffic_status/, // nginx-module-vts
  /^modsecurity/, // ModSecurity-nginx
  /^geoip2/, // ngx_http_geoip2_module
  /^pagespeed$/,
  /^echo(?:_|$)/, // echo-nginx-module
  /^set_/, // set-misc (official set_real_ip_from is in the catalog)
  /^srcache_/,
  /^redis2?_/,
  /^upstream_fair$|^sticky$/,
  /^vod(?:_|$)/,
  /^rtmp(?:_|$)/,
  /^push_stream_/,
  /^nchan_/,
  /^ssl_ct(?:_|$)/,
  /^zstd(?:_|$)/,
  /^otel_/,
  /^opentracing/,
  /^dav_ext_/,
  /^fancyindex/,
  /^naxsi_|^LearningMode$|^SecRulesEnabled$|^SecRulesDisabled$|^DeniedUrl$|^CheckRule$|^BasicRule$|^MainRule$|^LibInjection(?:Sql|Xss)$/,
  /^njs_/,
];

export function isThirdPartyDirective(name: string): boolean {
  return THIRD_PARTY_PATTERNS.some((pattern) => pattern.test(name));
}
