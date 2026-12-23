import { DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { buildPinoParams } from './pino-config.helpers.js';
import { loadPinoConfig } from './pino-config.loader.js';
import type { AppLoggerForRootAsyncOptions, AppLoggerOptions } from './pino-config.types.js';

@Module({})
export class AppLoggerModule {
  static forRoot(options: AppLoggerOptions): DynamicModule {
    return LoggerModule.forRoot(buildPinoParams(options, loadPinoConfig(options.pinoConfigEnabled)));
  }

  static forRootAsync<TDeps extends readonly unknown[]>(options: AppLoggerForRootAsyncOptions<TDeps>): DynamicModule {
    return LoggerModule.forRootAsync({
      imports: options.imports,
      inject: options.inject,
      useFactory: async (...args: TDeps) => {
        const appOpts = await options.useFactory(...args);
        return buildPinoParams(appOpts, loadPinoConfig(appOpts.pinoConfigEnabled));
      },
    });
  }
}
