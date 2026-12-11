import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ConfigModule } from '../config/config.module';
import { OrgModule } from '../org/org.module';
import { TodoModule } from '../todo/todo.module';
import { TicketController } from './ticket.controller';
import { TicketService } from './ticket.service';
import { TicketSetup } from './ticket.todos';

@Module({ imports: [ConfigModule, OrgModule, AuditModule, TodoModule], controllers: [TicketController], providers: [TicketService, TicketSetup], exports: [TicketService] })
export class TicketModule {}
