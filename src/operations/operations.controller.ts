import { Controller, Get, Res } from '@nestjs/common';
import { Response } from 'express';
import { OperationsService } from './operations.service';

@Controller('api/v1/ops')
export class OperationsController {
  constructor(private readonly operationsService: OperationsService) {}

  @Get('health')
  async getHealth(@Res() res: Response): Promise<void> {
    const report = await this.operationsService.getHealthReport();
    res.status(report.httpStatus).json(report.body);
  }
}

