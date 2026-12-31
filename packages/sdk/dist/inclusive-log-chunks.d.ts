/** 両端を含むブロック範囲を固定幅で並べる（重なり・隙間なし）。 */
export declare function inclusiveLogChunks(fromBlock: bigint, toBlock: bigint, span: bigint): {
    fromBlock: bigint;
    toBlock: bigint;
}[];
