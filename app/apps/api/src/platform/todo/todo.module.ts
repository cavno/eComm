import { Module } from '@nestjs/common';
import { MdmModule } from '../mdm/mdm.module';
import { OrgModule } from '../org/org.module';
import { TodoController } from './todo.controller';
import { TodoRegistry } from './todo.registry';
import { TodoService } from './todo.service';

@Module({ imports: [MdmModule, OrgModule], controllers: [TodoController], providers: [TodoRegistry, TodoService], exports: [TodoRegistry] })
export class TodoModule {}
