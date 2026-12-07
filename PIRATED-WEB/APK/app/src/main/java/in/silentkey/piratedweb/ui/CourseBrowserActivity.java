package in.silentkey.piratedweb.ui;

import android.content.Intent;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import java.util.Arrays;
import java.util.List;

import in.silentkey.piratedweb.AppConfig;
import in.silentkey.piratedweb.R;

public class CourseBrowserActivity extends AppCompatActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_course_browser);

        String course = getIntent().getStringExtra("course");
        setTitle("11_pcm".equals(course) ? "Class 11 PCM" : "Class 12 PCM");

        RecyclerView recyclerView = findViewById(R.id.categoryRecyclerView);
        recyclerView.setLayoutManager(new LinearLayoutManager(this));

        List<String> categories = "11_pcm".equals(course)
                ? Arrays.asList(AppConfig.CLASS_11_CATEGORIES)
                : Arrays.asList("PHYSICS", "CHEMISTRY", "MATH", "TEST");

        recyclerView.setAdapter(new CategoryAdapter(categories, (category) -> {
            // Open video player or chapter list for selected subject
            Intent intent = new Intent(this, VideoPlayerActivity.class);
            intent.putExtra("subject_name", category);
            startActivity(intent);
        }));
    }

    interface OnItemClickListener {
        void onItemClick(String category);
    }

    static class CategoryAdapter extends RecyclerView.Adapter<CategoryAdapter.ViewHolder> {
        private final List<String> items;
        private final OnItemClickListener listener;

        CategoryAdapter(List<String> items, OnItemClickListener listener) {
            this.items = items;
            this.listener = listener;
        }

        @NonNull
        @Override
        public ViewHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
            View view = LayoutInflater.from(parent.getContext()).inflate(R.layout.item_folder_card, parent, false);
            return new ViewHolder(view);
        }

        @Override
        public void onBindViewHolder(@NonNull ViewHolder holder, int position) {
            String item = items.get(position);
            holder.title.setText(item);
            holder.itemView.setOnClickListener(v -> listener.onItemClick(item));
        }

        @Override
        public int getItemCount() {
            return items.size();
        }

        static class ViewHolder extends RecyclerView.ViewHolder {
            TextView title;
            ViewHolder(View itemView) {
                super(itemView);
                title = itemView.findViewById(R.id.folderTitle);
            }
        }
    }
}
