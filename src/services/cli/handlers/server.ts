import { controlQuestionServer, readQuestionServer } from '../../questionServer/control'
import type { CliHandlerGroup } from '../contracts'

export const serverHandlers = {
  'server.status': readQuestionServer,
  'server.start': (_p, context) => controlQuestionServer('start', context.assertActive),
  'server.stop': (_p, context) => controlQuestionServer('stop', context.assertActive),
} satisfies CliHandlerGroup<'server'>
