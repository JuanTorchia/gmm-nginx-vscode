import catalogJson from '../data/ingress-nginx-annotations.json';

export type Portability = 'exact' | 'approximate' | 'none';

export interface MigrationTarget {
  readonly portability: Portability;
  readonly equivalent: string;
}

export interface IngressAnnotationDefinition {
  readonly name: string;
  readonly type: string;
  readonly documentation: string;
  readonly docsUrl: string;
  readonly migration: {
    readonly gatewayApi: MigrationTarget;
    readonly traefik: MigrationTarget;
    readonly f5: MigrationTarget;
    readonly haproxy: MigrationTarget;
  };
}

interface CatalogData {
  readonly version: string;
  readonly source: string;
  readonly sourceSha256: string;
  readonly haproxyMigrationSource: string;
  readonly haproxyMigrationSourceSha256: string;
  readonly annotations: readonly IngressAnnotationDefinition[];
}

const catalog = catalogJson as CatalogData;
const byName = new Map(catalog.annotations.map((annotation) => [annotation.name, annotation]));

/** Immutable ingress-nginx annotation catalog generated from the final official documentation. */
export function getIngressCatalog(): CatalogData {
  return catalog;
}

export function findIngressAnnotation(name: string): IngressAnnotationDefinition | undefined {
  return byName.get(name);
}

