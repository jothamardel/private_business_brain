import { Module } from '@nestjs/common';
import { ModelsModule } from '../models/models.module';
import { OperationsController } from './operations.controller';
import { OperationsService } from './operations.service';

@Module({
  imports: [ModelsModule],
  controllers: [OperationsController],
  providers: [OperationsService],
})
export class OperationsModule {}

