import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Actor, GovernanceGuard, Roles } from '../governance/governance.guard';
import { ActorContext } from '../governance/roles.util';
import { IngestDocumentDto } from './dto/ingest-document.dto';
import { QueryKnowledgeDto } from './dto/query-knowledge.dto';
import { KnowledgeService } from './knowledge.service';

@Controller('api/v1/knowledge')
@UseGuards(GovernanceGuard)
export class KnowledgeController {
  constructor(private readonly knowledgeService: KnowledgeService) {}

  @Post('documents')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 15 * 1024 * 1024, // 15 MB cap
      },
    }),
  )
  async ingestDocument(
    @Actor() actor: ActorContext,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: IngestDocumentDto,
  ) {
    return this.knowledgeService.ingestDocument(actor, file, body);
  }

  @Get('documents')
  async listDocuments(@Actor() actor: ActorContext) {
    return this.knowledgeService.listDocuments(actor);
  }

  @Delete('documents/:id')
  @Roles('admin')
  async deleteDocument(@Param('id') id: string) {
    return this.knowledgeService.deleteDocument(id);
  }

  @Post('query')
  @HttpCode(HttpStatus.OK)
  async queryKnowledge(@Actor() actor: ActorContext, @Body() body: QueryKnowledgeDto) {
    return this.knowledgeService.queryKnowledge(actor, body);
  }
}

