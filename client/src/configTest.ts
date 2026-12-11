import * as fs from 'fs';
import * as path from 'path';

/** Where Test Configuration runs nginx, as in the JetBrains plugin. */
export type TestRunner = 'local' | 'docker-image' | 'docker-container';

export const DEFAULT_DOCKER_IMAGE = 'nginx:stable-alpine';

/** In-container path the Docker image runner mounts the config directory at. */
export const CONTAINER_PREFIX = '/etc/nginx';

/** The program to run, what it tests, and how to turn a path nginx prints into a local one. */
export interface TestCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly subject: string;
  localPath(nginxPath: string): string | undefined;
}

export interface ErrorLocation {
  readonly path: string;
  readonly line: number;
  readonly message: string;
  readonly severity: string;
}

// nginx: [emerg] unknown directive "foo" in /etc/nginx/conf.d/app.conf:12
const ERROR_LOCATION = /\[(emerg|alert|crit|error)\] (.*) in (.+):(\d+)\s*$/m;

const TOP_LEVEL_MAIN_BLOCK = /^(?:events|http|stream)\s*\{/m;

export function localCommand(nginx: string, config: string): TestCommand {
  return {
    command: nginx,
    args: ['-t', '-c', config],
    cwd: path.dirname(config),
    subject: path.basename(config),
    localPath: (nginxPath) => nginxPath,
  };
}

/** `docker run --rm --network none -v <dir>:/etc/nginx:ro <image> nginx -t -c /etc/nginx/<file>`. */
export function dockerImageCommand(image: string, config: string): TestCommand {
  const directory = path.dirname(config);
  return {
    command: 'docker',
    args: [
      'run', '--rm', '--network', 'none',
      '-v', `${directory}:${CONTAINER_PREFIX}:ro`,
      image, 'nginx', '-t', '-c', `${CONTAINER_PREFIX}/${path.basename(config)}`,
    ],
    subject: path.basename(config),
    localPath: (nginxPath) => mapContainerPath(nginxPath, directory),
  };
}

/** `docker exec <container> nginx -t`: tests the container's own config, mapped to the project when it mirrors /etc/nginx. */
export function dockerContainerCommand(container: string, localConfigDirectory: string | undefined): TestCommand {
  return {
    command: 'docker',
    args: ['exec', container, 'nginx', '-t'],
    subject: container,
    localPath: (nginxPath) => (localConfigDirectory === undefined ? undefined : mapContainerPath(nginxPath, localConfigDirectory)),
  };
}

export function mapContainerPath(nginxPath: string, directory: string): string | undefined {
  if (nginxPath !== CONTAINER_PREFIX && !nginxPath.startsWith(`${CONTAINER_PREFIX}/`)) {
    return isFile(nginxPath) ? nginxPath : undefined;
  }
  return path.join(directory, ...nginxPath.slice(CONTAINER_PREFIX.length).split('/').filter(Boolean));
}

/** The first file and line nginx blamed, if any. */
export function errorLocation(output: string): ErrorLocation | undefined {
  const match = ERROR_LOCATION.exec(output);
  if (!match) return undefined;
  return { severity: match[1], message: match[2], path: match[3], line: Number(match[4]) };
}

export function errorMessage(location: ErrorLocation): string {
  return `nginx -t: ${location.message}`;
}

/** A config `nginx -t -c` can load on its own: it has a top-level `events`, `http` or `stream` block. */
export function isMainConfig(text: string): boolean {
  return TOP_LEVEL_MAIN_BLOCK.test(text);
}

function isFile(file: string): boolean {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path nginx printed, only checked for existence
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
