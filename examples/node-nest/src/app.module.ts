import { Controller, Get, Module } from '@nestjs/common';

@Controller()
export class AppController {
  @Get()
  hello(): string {
    return 'ok\n';
  }
}

@Module({ controllers: [AppController] })
export class AppModule {}
