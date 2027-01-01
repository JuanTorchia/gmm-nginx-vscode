// Configs for the structure and reference rules. test/validator/structureRules.test.ts
// checks the diagnostics and scripts/validate-diagnostics.cjs checks that nginx agrees:
// `error` is part of what `nginx -t` prints, and cases without one must load.

const http = (body) => `events {}\nhttp {\n${body}\n}\n`;
const server = (body) => http(`server {\nlisten 8080;\n${body}\n}`);
const location = (body) => server(`location / {\n${body}\n}`);
const stream = (body) => `events {}\nstream {\n${body}\n}\n`;
const mail = (body) => `events {}\nmail {\nauth_http 127.0.0.1:9000;\n${body}\n}\n`;
const listens = (...values) => values.map((value) => `server { listen ${value}; }`).join('\n');
const streamListens = (...values) => values.map((value) => `server { listen ${value}; return ok; }`).join('\n');

const URI_PART = '"proxy_pass" cannot have URI part';
const reject = (code, error, cases) => Object.entries(cases).map(([name, config]) => ({ name, config, code, error }));
const accept = (cases) => Object.entries(cases).map(([name, config]) => ({ name, config }));

module.exports = [
  ...reject('duplicate-location', 'duplicate location', {
    'same prefix': server('location /a {}\nlocation /a {}'),
    'prefix and ^~': server('location ^~ /a {}\nlocation /a {}'),
    'glued exact modifier': server('location =/a {}\nlocation = /a {}'),
    'quoted': server('location "/a" {}\nlocation /a {}'),
    'nested siblings': server('location /a {\nlocation /a/b {}\nlocation /a/b {}\n}'),
  }),
  ...reject('duplicate-upstream', 'duplicate upstream', {
    'http upstream': http('upstream app { server 127.0.0.1:1; }\nupstream app { server 127.0.0.1:2; }'),
    'upstream in another case': http('upstream app { server 127.0.0.1:1; }\nupstream APP { server 127.0.0.1:2; }'),
    'stream upstream': stream('upstream app { server 127.0.0.1:1; }\nupstream app { server 127.0.0.1:2; }'),
  }),
  ...reject('duplicate-listen', 'a duplicate default server', {
    'default_server twice': http(listens('8080 default_server', '8080 default_server')),
    'the old "default" name': http(listens('8080 default', '8080 default_server')),
    'every IPv4 address, written in three ways': http(listens('8080 default_server', '*:8080', '0.0.0.0:8080 default_server')),
    'one IPv6 address, written in two ways': http(listens('[::]:8080 default_server', '[0:0::0]:8080 default_server')),
    'an address without port': http(listens('127.0.0.1 default_server', '127.0.0.1:80 default_server')),
    'a Unix socket': http(listens('unix:/tmp/a.sock default_server', 'unix:/tmp/a.sock default_server')),
    'stream default_server twice': stream(streamListens('9000 default_server', '9000 default_server')),
  }),
  ...reject('duplicate-listen', 'duplicate listen options', {
    'backlog twice': http(listens('8080 backlog=10', '8080 backlog=10')),
    'ipv6only twice': http(listens('[::]:8080 ipv6only=on', '[::]:8080 ipv6only=on')),
    'reuseport for QUIC twice': http(listens('8443 quic reuseport', '8443 quic reuseport')),
    'different options': http(listens('8080 default_server so_keepalive=on', '8080 rcvbuf=8k')),
    'stream options': stream(streamListens('9000 backlog=10', '9000 backlog=10')),
  }),
  ...reject('duplicate-listen', 'a duplicate listen', {
    'one server, same port': http('server {\nlisten 8080;\nlisten *:8080;\n}'),
    'one stream server, same port': stream('server {\nlisten 9000;\nlisten 9000;\nreturn ok;\n}'),
  }),
  ...reject('duplicate-listen', 'address and port pair', {
    'two mail servers': mail('server { listen 2525; protocol smtp; }\nserver { listen 2525; protocol smtp; }'),
  }),
  ...reject('duplicate-directive', 'directive is duplicate', {
    'root': server('root /a;\nroot /b;'),
    'proxy_pass': location('proxy_pass http://127.0.0.1:1;\nproxy_pass http://127.0.0.1:2;'),
    'client_max_body_size': http('client_max_body_size 1m;\nclient_max_body_size 2m;'),
    'auth_basic': location('auth_basic a;\nauth_basic b;'),
    'expires': location('expires 1d;\nexpires 2d;'),
    'proxy_bind': location('proxy_bind 127.0.0.1;\nproxy_bind 127.0.0.2;'),
    'limit_rate': location('limit_rate 1k;\nlimit_rate 2k;'),
    'keepalive in an upstream': http('upstream app {\nserver 127.0.0.1:1;\nkeepalive 1;\nkeepalive 2;\n}'),
    'keepalive_timeout in an upstream': http('upstream app {\nserver 127.0.0.1:1;\nserver 127.0.0.1:2;\nkeepalive_timeout 1s;\nkeepalive_timeout 2s;\n}'),
    'limit_except': location('limit_except GET { deny all; }\nlimit_except POST { deny all; }'),
    'worker_processes': `worker_processes 1;\nworker_processes 2;\n${http('')}`,
    'worker_connections': 'events {\nworker_connections 10;\nworker_connections 20;\n}\nhttp {}\n',
    'two http blocks': `${http('')}http {}\n`,
    'stream proxy_pass': stream('server {\nlisten 9000;\nproxy_pass 127.0.0.1:1;\nproxy_pass 127.0.0.1:2;\n}'),
    'alias after root': location('root /a;\nalias /b/;'),
  }),
  ...reject('proxy-pass-uri', URI_PART, {
    'regex location': server('location ~ ^/a { proxy_pass http://127.0.0.1:1/x; }'),
    'case-insensitive regex, only a slash': server('location ~* ^/a { proxy_pass http://127.0.0.1:1/; }'),
    'regex glued to its modifier': server('location ~^/a { proxy_pass http://127.0.0.1:1/x; }'),
    'named location': server('location @a { proxy_pass http://127.0.0.1:1/; }'),
    'if in location': location('if ($arg_a) { proxy_pass http://127.0.0.1:1/x; }'),
    'limit_except': location('limit_except GET { proxy_pass http://127.0.0.1:1/x; }'),
    'query string': server('location ~ ^/a { proxy_pass http://127.0.0.1:1?a=b; }'),
    'Unix socket': server('location ~ ^/a { proxy_pass http://unix:/tmp/app.sock:/x; }'),
  }),
  ...reject('nested-location', 'is outside location', {
    'another prefix': server('location /a {\nlocation /b {}\n}'),
    'exact location in another prefix': server('location /a {\nlocation = /b {}\n}'),
    'shorter than the outer one': server('location /a/ {\nlocation /a {}\n}'),
    'prefix in regex': server('location ~ ^/a {\nlocation /a/b {}\n}'),
  }),
  ...reject('nested-location', 'cannot be inside the exact location', {
    'inside an exact location': server('location = /a {\nlocation /a/b {}\n}'),
    'regex inside an exact location': server('location = /a {\nlocation ~ b {}\n}'),
  }),
  ...reject('nested-location', 'cannot be inside the named location', {
    'inside a named location': server('location @a {\nlocation /b {}\n}'),
  }),
  ...reject('nested-location', 'can be on the server level only', {
    'named location inside another': server('location /a {\nlocation @b {}\n}'),
  }),
  ...reject('unknown-variable', 'unknown "', {
    'return': location('return 200 "$hots";'),
    'proxy_set_header': location('proxy_set_header Host $htps_host;'),
    'braces': location('return 200 "a${nope}b";'),
    'log_format': http('log_format main "$remote_addr $nope";'),
    'if condition': server('if ($nope = 1) { return 404; }'),
    'map source': http('map $nope $mapped { default 1; }'),
    'map value': http('map $uri $mapped { default $nope; }'),
    'set value': server('set $a $nope;'),
    'http variable in stream': stream('server {\nlisten 9000;\nreturn $request_uri;\n}'),
    'stream variable in http': location('return 200 $ssl_preread_server_name;'),
  }),
  ...reject('unknown-zone', 'zero size shared memory zone', {
    'limit_req': location('limit_req zone=nope burst=5;'),
    'limit_conn': location('limit_conn nope 5;'),
    'stream limit_conn': stream('server {\nlisten 9000;\nlimit_conn nope 5;\nreturn ok;\n}'),
  }),
  ...reject('unknown-zone', 'is unknown', {
    'proxy_cache': location('proxy_cache nope;'),
    'fastcgi_cache': location('fastcgi_cache nope;'),
  }),
  ...reject('unknown-log-format', 'unknown log format', {
    'access_log': server('access_log /tmp/a.log nofmt;'),
    'parameter in place of the format': server('access_log /tmp/a.log buffer=32k;'),
    'combined in stream': stream('access_log /tmp/a.log combined;'),
  }),
  ...accept({
    'locations nginx tells apart': server('location = /a {}\nlocation /a {}\nlocation /a/ {}\nlocation /A {}'),
    'repeated regex and named locations': server('location ~ /a {}\nlocation ~ /a {}\nlocation ~* /a {}\nlocation @a {}\nlocation @a {}'),
    'the same location at another level': server('location /a {\nlocation /a {}\nlocation /a/b {}\n}\nlocation /a/b {}'),
    'the same location in two servers': http('server {\nlisten 8080;\nlocation /a {}\n}\nserver {\nlisten 8081;\nlocation /a {}\n}'),
    'nested regex locations': server('location /a {\nlocation ~ \\.php$ {}\n}\nlocation ~ ^/b {\nlocation ~ \\.php$ {}\n}'),
    'nested location without a slash': server('location /a {\nlocation /ab {}\n}'),
    'one upstream name in http and stream': `${http('upstream app { server 127.0.0.1:1; }')}stream { upstream app { server 127.0.0.1:2; } }\n`,
    'default_server on different sockets': http(listens('8080 default_server', '8081 default_server', '[::]:8080 default_server', '127.0.0.1:8080 default_server')),
    'one default_server and one set of options': http(listens('8080 default_server backlog=10', '8080', '*:8080')),
    'IPv4 and IPv6 in one server': http('server {\nlisten 8080;\nlisten [::]:8080 ipv6only=on;\n}'),
    'TCP and UDP stream servers': stream(streamListens('9000', '9000 udp', '9001')),
    'two stream servers on a port': stream('server { listen 9000; server_name a.test; return a; }\nserver { listen 9000; server_name b.test; return b; }'),
    'directives nginx reads many times': server(
      'access_log /tmp/a.log;\naccess_log /tmp/b.log combined;\nadd_header X-A a;\nadd_header X-B b;\nserver_name a.test;\nserver_name b.test;\nerror_page 404 /404;\nerror_page 500 /500;\nindex a;\nindex b;\nrewrite ^/a /b;\nrewrite ^/c /d;\nallow 127.0.0.1;\nallow 127.0.0.2;\nset $a 1;\nset $a 2;\ngzip_types text/css;\ngzip_types text/plain;'),
    'directives that only refuse some repetitions': `${http('limit_req_zone $uri zone=a:1m rate=1r/s;\nlimit_req_zone $uri zone=b:1m rate=1r/s;\nserver {\nlisten 8080;\nlimit_req zone=a;\nlimit_req zone=b;\nproxy_redirect http://a/ /;\nproxy_redirect http://b/ /;\nproxy_cookie_path /a /b;\nproxy_cookie_path /c /d;\n}')}`,
    'the same directive at every level': http('root /a;\nserver {\nlisten 8080;\nroot /b;\nlocation / {\nroot /c;\nif ($arg_a) { root /d; }\n}\n}'),
    'proxy_pass in location and in if': location('if ($arg_a) { proxy_pass http://127.0.0.1:1; }\nproxy_pass http://127.0.0.1:2/x;'),
    'proxy_pass without URI, or built from a variable': server('location ~ ^/a(.*) { proxy_pass http://127.0.0.1:1/b$1; }\nlocation ~ ^/b { proxy_pass http://127.0.0.1:1; }\nlocation @c { proxy_pass http://unix:/tmp/app.sock; }\nlocation /d { proxy_pass http://127.0.0.1:1/d; }'),
    'variables of every origin': http(
      'map $http_x $mapped {\n"~^(?<from_map>.+)$" $from_map;\ndefault $uri;\n}\ngeo $geo_a { default 1; }\ngeo $http_y $geo_b { default 1; }\nsplit_clients $remote_addr $split { * a; }\nserver {\nlisten 8080;\nserver_name "~^(?<from_name>.+)$";\nset $from_set 1;\nauth_request_set $from_auth $upstream_http_x;\nlocation ~ "^/(?P<from_location>.+)$" {\nreturn 200 "$1 $mapped $from_map $geo_a $geo_b $split $from_name $From_Set $from_auth $from_location $arg_x $cookie_x $sent_http_x $Host ${scheme}";\n}\n}'),
    'a variable another server sets': http('server {\nlisten 8080;\nreturn 200 $elsewhere;\n}\nserver {\nlisten 8081;\nset $elsewhere 1;\n}'),
    'text nginx does not evaluate': server('server_name $nope;\ndefault_type $nope;\nrewrite ^/a$nope /b;\nlocation ~ \\.php$ {}'),
    'variables of the source that nginx.org does not list': location('return 200 "$upstream_cache_etag $proxy_internal_chunked";'),
    'zones and formats defined after or before': http(
      'log_format Main "$uri";\nserver {\nlisten 8080;\nlimit_req zone=req;\nlimit_conn conn 5;\nproxy_cache pages;\nfastcgi_cache off;\nscgi_cache $arg_zone;\naccess_log /tmp/a.log main;\naccess_log /tmp/b.log combined buffer=32k;\n}\nlimit_req_zone $uri zone=req:1m rate=1r/s;\nlimit_conn_zone $uri zone=conn:1m;\nproxy_cache_path /tmp/cache levels=1:2 keys_zone=pages:1m;'),
  }),
];
