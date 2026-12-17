import * as OpenCC from 'opencc-js'

const simplify = OpenCC.Converter({ from: 'tw', to: 'cn' })

export function scoringUnits(text, group) {
  let normalized = text.normalize('NFKC').toLowerCase().replaceAll('’', "'")
  if (group !== 'ja') normalized = simplify(normalized)
  if (group === 'mixed') {
    return normalized.match(/\p{Script=Han}|[a-z]+(?:'[a-z]+)*|[0-9]+|[\p{L}\p{N}]/gu) ?? []
  }
  return normalized.match(/[\p{L}\p{N}]/gu) ?? []
}

export function editDistance(reference, recognized) {
  let previous = Array.from({ length: recognized.length + 1 }, (_, index) => index)
  for (const [index, expected] of reference.entries()) {
    const current = [index + 1]
    for (const [position, actual] of recognized.entries()) {
      current.push(Math.min(current[position] + 1, previous[position + 1] + 1,
        previous[position] + Number(expected !== actual)))
    }
    previous = current
  }
  return previous[recognized.length]
}

export function score(reference, recognized, group) {
  const expected = scoringUnits(reference, group)
  return { edits: editDistance(expected, scoringUnits(recognized, group)), referenceUnits: expected.length }
}
