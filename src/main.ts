import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  const configService = app.get(ConfigService);
  const port = Number(configService.get<string>('PORT', '3000')) || 3000;
  const aiMode = configService.get<string>('AI_MODE', 'external');

  await app.listen(port);
  logger.log(`Private Business Brain API listening on port ${port} (AI_MODE=${aiMode})`);
}

void bootstrap();

