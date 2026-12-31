/** 両端を含むブロック範囲を固定幅で並べる（重なり・隙間なし）。 */
export function inclusiveLogChunks(fromBlock, toBlock, span) {
    const out = [];
    if (span < 1n || toBlock < fromBlock)
        return out;
    for (let from = fromBlock; from <= toBlock;) {
        const to = from + span - 1n <= toBlock ? from + span - 1n : toBlock;
        out.push({ fromBlock: from, toBlock: to });
        if (to === toBlock)
            break;
        from = to + 1n;
    }
    return out;
}
