import type { ScheduleFormat } from '@/types/schedule';

import { AmazonParser } from './processor/amazon';
import { CloudflareWorkersParser } from './processor/cf-workers';
import { NodeParser } from './processor/node';
import { QuartzParser } from './processor/quartz';
import { SystemdParser } from './processor/systemd';
import type { ScheduleParser } from './processor/types';
import { UNIXParser } from './processor/unix';

export const Processors: Record<ScheduleFormat, ScheduleParser> = {
  amazon: AmazonParser,
  'cf-workers': CloudflareWorkersParser,
  node: NodeParser,
  quartz: QuartzParser,
  systemd: SystemdParser,
  unix: UNIXParser,
};
