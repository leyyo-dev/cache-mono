// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { CacheConnectionScopeItems } from './cache-connection-scope.ts';
import { CacheTopologyItems } from './cache-topology.ts';

defineLiteral(CacheConnectionScopeItems, 'leyyo.cache.CacheConnectionScope');
defineLiteral(CacheTopologyItems, 'leyyo.cache.CacheTopology');
