import { replay } from "./position";

/**
 * Paul Morphy against the Duke of Brunswick and Count Isouard, played in a box
 * at the Paris Opera in 1858.
 */
export const OPERA_GAME = replay(
  `e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5
   Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#`.split(/\s+/),
);
