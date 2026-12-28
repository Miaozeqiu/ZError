import { groups, scenario } from './scenarios.mjs'
import { groups as observationGroups, scenario as observationScenario } from './observation-scenarios.mjs'
import { groups as navigationGroups, scenario as navigationScenario } from './navigation-scenarios.mjs'
import { groups as inspectionGroups, scenario as inspectionScenario } from './inspection-scenarios.mjs'

const suites = [
  [groups, scenario],
  [observationGroups, observationScenario],
  [navigationGroups, navigationScenario],
  [inspectionGroups, inspectionScenario],
]
export const cases = new Map(suites.flatMap(([ids, create]) => ids.map(id => [id, create])))
