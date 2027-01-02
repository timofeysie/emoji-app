import { Module } from '@nestjs/common';
import { ChatController } from './chat.controller';
import { ChatContextController } from './chat/chat-context.controller';
import { ChatContextService } from './chat/chat-context.service';
import { ContentDraftsController } from './content/content-drafts.controller';
import { ChapterDraftsService } from './content/chapter-drafts.service';
import { LibraryController } from './content/library.controller';
import { BookContentService } from './learning/book-content.service';
import { BookRepository } from './persistence/book.repository';
import { YallaLibraryService } from './yalla/yalla-library.service';
import { ContentDraftRepository } from './persistence/content-draft.repository';
import { BadgesController } from './badges.controller';
import { HardwareController } from './hardware.controller';
import { BadgeStateService } from './badge-state.service';
import { MongoService } from './persistence/mongo.service';
import { GameDataRepository } from './persistence/game-data.repository';
import { GameFlowController } from './game-flow.controller';
import { NfcCardsController } from './nfc-cards.controller';
import { NfcCardService } from './nfc-card.service';
import { VersionController } from './version.controller';
import { PairBindingsController } from './pair-bindings.controller';
import { PlayersController } from './players.controller';
import { PlayerRepository } from './persistence/player.repository';
import { StationRosterSync } from './station-roster-sync';
import { XapiExportController } from './xapi/xapi-export.controller';
import { GameExportService } from './xapi/game-export.service';
import { LeitnerGamesController } from './learning/leitner-games.controller';
import { LearningProgressController } from './learning/progress.controller';
import { RoundFlowService } from './games/round-flow.service';
import { HardwareWatchService } from './games/hardware-watch.service';
import { LeitnerSetupService } from './learning/leitner-setup.service';
import { YallaContentController } from './yalla/yalla-content.controller';
import { YallaProgressController } from './yalla/yalla-progress.controller';
import { YallaPracticeController } from './yalla/yalla-practice.controller';
import { LearningProgressService } from './learning/learning-progress.service';
import { LeitnerPlanner } from './learning/leitner-planner';
import { MeController } from './me.controller';
import { LearnerService } from './learner.service';
import { LandGrabGamesController } from './land-grab/land-grab-games.controller';
import { LandGrabGamesService } from './land-grab/land-grab-games.service';
import { LandGrabGateway } from './land-grab/land-grab.gateway';
import { UserRepository } from './persistence/user.repository';

@Module({
  controllers: [
    ChatController,
    ChatContextController,
    ContentDraftsController,
    LibraryController,
    BadgesController,
    GameFlowController,
    HardwareController,
    NfcCardsController,
    VersionController,
    PairBindingsController,
    PlayersController,
    XapiExportController,
    LearningProgressController,
    LeitnerGamesController,
    YallaContentController,
    YallaProgressController,
    YallaPracticeController,
    MeController,
    LandGrabGamesController,
  ],
  providers: [
    ChatContextService,
    ContentDraftRepository,
    BookRepository,
    BookContentService,
    ChapterDraftsService,
    YallaLibraryService,
    LearningProgressService,
    LeitnerPlanner,
    BadgeStateService,
    MongoService,
    GameDataRepository,
    PlayerRepository,
    NfcCardService,
    StationRosterSync,
    GameExportService,
    RoundFlowService,
    HardwareWatchService,
    LeitnerSetupService,
    UserRepository,
    LearnerService,
    LandGrabGamesService,
    LandGrabGateway,
  ],
  exports: [MongoService, GameDataRepository],
})
export class AppModule {}
