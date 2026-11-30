import React from 'react';
import { ListTodo } from 'lucide-react';
import { TOOL_TABS, ToolTabId } from '../dashboard/layout';
import { useLayoutStore } from '../stores/layoutStore';
import { cn } from '../utils/cn';
import SettingsMenu from './SettingsMenu';
import LoginButton from './LoginButton';
import './ToolTabBar.css';

interface Props {
  onOpenWorkspaces: () => void;
  onOpenJira: () => void;
  onOpenNotes: () => void;
}

export default function ToolTabBar({ onOpenWorkspaces, onOpenJira, onOpenNotes }: Props): React.ReactElement {
  const activeTab = useLayoutStore((s) => s.activeTab);
  const setActiveTab = useLayoutStore((s) => s.setActiveTab);
  const todoOpen = useLayoutStore((s) => s.todoPanel.open);
  const toggleTodoPanel = useLayoutStore((s) => s.toggleTodoPanel);

  return (
    <div className="tool-tab-bar">
      <div className="tool-tab-bar__tabs">
        <button
          className={cn('tool-tab-bar__todo', todoOpen && 'tool-tab-bar__todo--open')}
          tabIndex={-1}
          title="TODO list"
          aria-pressed={todoOpen}
          data-todo-toggle
          onClick={toggleTodoPanel}
        >
          <ListTodo size={18} />
        </button>
        {TOOL_TABS.map((tab) => {
          const isActive = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              className={`tool-tab-bar__tab ${isActive ? 'tool-tab-bar__tab--active' : 'tool-tab-bar__tab--inactive'}`}
              tabIndex={-1}
              onClick={() => setActiveTab(tab.id as ToolTabId)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      <div className="tool-tab-bar__right">
        <LoginButton />
        <SettingsMenu
          onOpenWorkspaces={onOpenWorkspaces}
          onOpenJira={onOpenJira}
          onOpenNotes={onOpenNotes}
        />
      </div>
    </div>
  );
}
