import { CheckIcon, ChevronDownIcon, FolderIcon, LayersIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";

export interface BoardProjectOption {
  /** Empty for every project at once. */
  readonly key: string;
  readonly title: string;
}

/** Which project's board to show: a searchable list that closes on a choice. */
export function BoardProjectPicker({
  projects,
  value,
  onChange,
}: {
  projects: ReadonlyArray<BoardProjectOption>;
  value: string;
  onChange: (key: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const choices: ReadonlyArray<BoardProjectOption> = [
    { key: "", title: gt("All projects") },
    ...projects,
  ];
  const chosen = choices.find((choice) => choice.key === value) ?? null;
  const needle = query.trim().toLowerCase();
  const searchLabel = gt("Search projects");
  return (
    <Combobox
      items={choices}
      filteredItems={choices.filter((choice) => choice.title.toLowerCase().includes(needle))}
      filter={null}
      autoHighlight
      open={open}
      itemToStringLabel={(choice) => choice.title}
      isItemEqualToValue={(a, b) => a.key === b.key}
      value={chosen}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      onValueChange={(choice) => {
        if (choice) onChange(choice.key);
        setOpen(false);
      }}
    >
      <ComboboxTrigger
        aria-label={gt("Filter by project")}
        render={<Button variant="outline" />}
        className="min-w-0 max-w-72"
      >
        {value === "" ? <LayersIcon aria-hidden /> : <FolderIcon aria-hidden />}
        <span className="min-w-0 truncate">{chosen?.title ?? gt("All projects")}</span>
        <ChevronDownIcon
          aria-hidden
          strokeWidth={1.75}
          className="-me-0.5 size-3.5 shrink-0 text-muted-foreground opacity-70"
        />
      </ComboboxTrigger>
      <ComboboxPopup align="start" className="w-80">
        <ComboboxSearchInput
          aria-label={searchLabel}
          placeholder={searchLabel}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>
          <T>No matches found.</T>
        </ComboboxEmpty>
        <ComboboxList>
          {(choice: BoardProjectOption) => (
            <ComboboxItem key={choice.key} value={choice}>
              {choice.key === "" ? (
                <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate">{choice.title}</span>
              {choice.key === value ? (
                <CheckIcon aria-hidden className="size-3.5 shrink-0" />
              ) : null}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
