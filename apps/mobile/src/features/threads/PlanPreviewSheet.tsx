import { View } from "react-native";

import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";

export function PlanPreviewSheet(props: {
  readonly title: string;
  readonly markdown: string;
  readonly onClose: () => void;
}) {
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  return (
    <Sheet title={props.title} onClose={props.onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 16 }}>
        <View className="mx-auto w-full max-w-[760px]">
          <SelectableMarkdownText markdown={props.markdown} textStyle={nativeTextStyle} />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}
