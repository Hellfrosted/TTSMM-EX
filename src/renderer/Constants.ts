import type { AppConfig } from 'model/AppConfig';
import { createDefaultAppConfig } from 'shared/app-config-defaults';
import api from './Api';

export const DEFAULT_CONFIG: AppConfig = createDefaultAppConfig(api.platform);
