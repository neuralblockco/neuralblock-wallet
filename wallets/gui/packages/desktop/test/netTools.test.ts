/** A node without the network tools (an nb-node from before them) is recognised, so the screens show a note. */
import { describe, expect, it } from 'vitest';
import { RpcError } from '@neuralblock/gui-core';
import { isMissingMethod } from '../src/main/services/nodeTools';

describe('a node without the network tools', () => {
  it('is recognised by its method-not-found answer', () => {
    expect(isMissingMethod(new RpcError(-32601, 'method not found: listbanned'))).toBe(true);
    expect(isMissingMethod(new RpcError(-29, 'node not found in connected nodes'))).toBe(false);
    expect(isMissingMethod(new Error('the node does not answer'))).toBe(false);
  });
});
