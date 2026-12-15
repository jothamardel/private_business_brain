import { Global, Module } from '@nestjs/common';
import { GovernanceController } from './governance.controller';
import { GovernanceGuard } from './governance.guard';

@Global()
@Module({
  controllers: [GovernanceController],
  providers: [GovernanceGuard],
  exports: [GovernanceGuard],
})
export class GovernanceModule {}

